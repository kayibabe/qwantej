import type { AccaStrategy, Fixture, MarketOption } from '../types/fixtures.ts';
import { isTicketAllowed, MIN_PICK_FAIR_PROBABILITY } from './marketPolicy.ts';
import { marketProbability } from './probability.ts';

/**
 * The single "pick" for a fixture.
 *
 * The green recommended-angle card, the highlighted odds tile, the settlement
 * label and the auto-built ticket all call `resolvePick`, so the screen can no
 * longer name three different markets for the same match. Strategy rules live
 * here and nowhere else.
 */

export function isPriced(market: MarketOption): boolean {
  return Number.isFinite(market.odds) && market.odds > 1;
}

/**
 * Rates how well a market fits the selected strategy. Used both to choose the
 * pick on one fixture and to rank fixtures against each other in a slip.
 */
export function scoreMarket(
  fixture: Fixture,
  market: MarketOption,
  strategy: AccaStrategy
): number {
  if (strategy === 'probability') {
    // Strict margin-adjusted probability, highest first. Bands are fine-grained
    // enough that league prestige only breaks genuine ties.
    return marketProbability(market);
  }

  const isRecommended = market.id === fixture.recommendedPickId ? 1.25 : 1.0;

  if (strategy === 'favorites') {
    return (1 / Math.max(market.odds, 1.05)) * isRecommended;
  }

  if (strategy === 'goals') {
    const isGoalsMarket =
      market.marketType === 'Goals' || market.marketType === 'BTTS' ? 1.55 : 0.8;
    return isGoalsMarket * isRecommended;
  }

  if (strategy === 'high-yield') {
    // Rebuilt after the longshot-accident review: yield now means the highest
    // price that still clears the qualified, >=70% fair-probability admission
    // policy. The old 2.10–3.40 band and monster accumulators are not eligible.
    const inBand = market.odds >= 1.3 && market.odds <= 1.5;
    const bandWeight = inBand ? 1.3 : market.odds > 1.8 ? 0.5 : 0.85;
    return (
      (bandWeight / (1 + Math.abs(market.odds - 1.4) * 0.25)) *
      isRecommended
    );
  }

  const balancedBand = market.odds >= 1.32 && market.odds <= 1.95 ? 1.35 : 0.9;
  return (1 / Math.max(market.odds, 1.1)) * balancedBand * isRecommended;
}

function highestProbability(markets: MarketOption[]): MarketOption {
  return markets.reduce((best, market) =>
    marketProbability(market) > marketProbability(best) ? market : best
  );
}

/**
 * Picks the market this strategy would back on `fixture`, or null when the book
 * has no usable, ticket-eligible price.
 *
 * `balanced` keeps following the server's `recommendedPickId` (computed from
 * the live book) so the card stays stable between re-renders. Every other
 * strategy is scored locally. Callers can pass a pool
 * (for example the outcomes left by the market filters) to restrict the pick.
 *
 * Selections barred by `marketPolicy` are filtered before scoring, so the card
 * and the auto-built ticket never recommend a bet the ticket builder refuses.
 */
export function resolvePick(
  fixture: Fixture,
  strategy: AccaStrategy,
  pool?: MarketOption[]
): MarketOption | null {
  const priced = (pool ?? fixture.markets)
    .filter(isPriced)
    // The fair-probability floor: a selection the market itself makes a
    // longshot is a known loser at every price band in the record. Callers
    // without a fair estimate (older archives) keep the metadata-only answer.
    .filter(
      (market) =>
        typeof market.fairProbability !== 'number' ||
        !Number.isFinite(market.fairProbability) ||
        market.fairProbability >= MIN_PICK_FAIR_PROBABILITY
    )
    .filter((market) => isTicketAllowed(market, fixture));
  if (priced.length === 0) return null;

  if (strategy === 'probability') return highestProbability(priced);

  if (strategy === 'balanced') {
    const recommended = priced.find(
      (market) => market.id === fixture.recommendedPickId
    );
    if (recommended) return recommended;
  }

  return priced.reduce((best, market) =>
    scoreMarket(fixture, market, strategy) >
    scoreMarket(fixture, best, strategy)
      ? market
      : best
  );
}
