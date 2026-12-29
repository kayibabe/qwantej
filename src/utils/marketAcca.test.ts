import test from 'node:test';
import assert from 'node:assert/strict';
import type { Fixture, MarketOption } from '../types/fixtures.ts';
import {
  BALANCED_SPEC,
  CONSERVATIVE_SPEC,
  buildMarketTicket,
  buildMarketTicketPortfolio,
  describeMarketTicketTier,
  isMarketTicketTierId,
  marketLegRejectionReason,
  marketTicketSummary,
} from './marketAcca.ts';
import { buildLegsFromRefs } from './accaMath.ts';
import { TICKET_SHAPES, matchTicketShape } from './ticketShapes.ts';
import { buildTicketVariants } from './ticketControls.ts';
import { guardTicket } from './ticketGuard.ts';
import { makeFixture, makeLeg, makeMarket } from './testFactories.ts';

const NOW = Date.UTC(2026, 11, 22, 12, 0);
const KICKOFF = NOW + 3 * 60 * 60 * 1000;

function pricedFixture(
  id: string,
  odds: number,
  fairProbability: number,
  overrides: Partial<Fixture> = {}
): Fixture {
  const market: MarketOption = {
    ...makeMarket(`${id}-1x2-h`, odds, '1X2', 'Home Win'),
    fairProbability,
  };
  return makeFixture({
    id,
    homeTeam: `${id} Homes`,
    awayTeam: `${id} Aways`,
    competition: `League ${id}`,
    status: 'Scheduled',
    statusShort: 'NS',
    awaitingResult: false,
    score: { home: null, away: null },
    matchDateIso: '2026-12-22',
    kickoffTimestamp: KICKOFF,
    pricedAt: new Date(NOW - 60_000).toISOString(),
    priceQuality: 'prematch',
    recommendedPickId: market.id,
    markets: [market],
    ...overrides,
  });
}

test('conservative tier returns the most likely valid three-leg ticket', () => {
  const fixtures = [
    pricedFixture('101', 1.35, 70),
    pricedFixture('102', 1.35, 70),
    pricedFixture('103', 1.35, 70),
  ];
  const ticket = buildMarketTicket(fixtures, 'conservative', { nowMs: NOW });

  assert.ok(ticket, 'expected a conservative ticket');
  assert.equal(ticket.tier, 'conservative');
  assert.equal(ticket.legs.length, 3);
  assert.ok(ticket.combinedOdds >= 2.0 && ticket.combinedOdds <= 2.6);
  for (const leg of ticket.legs) {
    assert.ok(leg.odds >= 1.2 && leg.odds <= 1.65);
    assert.equal(leg.fairProbability, 70);
  }
  assert.equal(ticket.fairChance, 34.3);
  assert.ok(ticket.expectedValue < 0, 'market pricing is disclosed negative EV');
  assert.ok(Math.abs(ticket.averageMargin - 5.5) < 0.01);

  const summary = marketTicketSummary(ticket);
  assert.equal(summary.tier, 'conservative');
  assert.equal(summary.legCount, 3);
  assert.equal(summary.combinedOdds, ticket.combinedOdds);
  assert.equal(summary.fairChance, ticket.fairChance);
  assert.match(describeMarketTicketTier('conservative').summary, /not a positive-edge claim/);
});

test('market tier gates reject expensive, out-of-band and non-prematch legs', () => {
  const highMargin = pricedFixture('201', 1.35, 50);
  assert.equal(
    marketLegRejectionReason(
      highMargin,
      highMargin.markets[0],
      CONSERVATIVE_SPEC,
      { nowMs: NOW }
    ),
    'MARGIN_TOO_HIGH'
  );

  const priceAdvantage = pricedFixture('202', 1.35, 80);
  assert.equal(
    marketLegRejectionReason(
      priceAdvantage,
      priceAdvantage.markets[0],
      CONSERVATIVE_SPEC,
      { nowMs: NOW }
    ),
    'PRICE_OUT_OF_LINE'
  );

  const tooLong = pricedFixture('203', 2.2, 43);
  assert.equal(
    marketLegRejectionReason(
      tooLong,
      tooLong.markets[0],
      CONSERVATIVE_SPEC,
      { nowMs: NOW }
    ),
    'LEG_ODDS_OUT_OF_TIER_BAND'
  );

  const started = pricedFixture('204', 1.35, 70, {
    status: 'Finished',
    statusShort: 'FT',
  });
  assert.equal(
    marketLegRejectionReason(started, started.markets[0], CONSERVATIVE_SPEC, {
      nowMs: NOW,
    }),
    'FIXTURE_NOT_ELIGIBLE'
  );

  const livePrice = pricedFixture('205', 1.35, 70, { priceQuality: 'live' });
  assert.equal(
    marketLegRejectionReason(
      livePrice,
      livePrice.markets[0],
      CONSERVATIVE_SPEC,
      { nowMs: NOW }
    ),
    'FIXTURE_NOT_ELIGIBLE'
  );

  const hiddenGoal = makeFixture({
    id: '206',
    homeTeam: '206 Homes',
    awayTeam: '206 Aways',
    competition: 'League 206',
    status: 'Scheduled',
    statusShort: 'NS',
    awaitingResult: false,
    score: { home: null, away: null },
    kickoffTimestamp: KICKOFF,
    pricedAt: new Date(NOW - 60_000).toISOString(),
    priceQuality: 'prematch',
    markets: [
      {
        ...makeMarket('206-goals-o55', 1.35, 'Goals', 'Over 5.5'),
        fairProbability: 70,
      },
    ],
  });
  assert.equal(
    marketLegRejectionReason(
      hiddenGoal,
      hiddenGoal.markets[0],
      CONSERVATIVE_SPEC,
      { nowMs: NOW }
    ),
    'MARKET_POLICY_EXCLUDED'
  );
});

test('same-league same-slot legs are rejected by the correlation ceiling', () => {
  const fixtures = [
    pricedFixture('301', 1.35, 70, { competition: 'One League' }),
    pricedFixture('302', 1.35, 70, { competition: 'One League' }),
    pricedFixture('303', 1.35, 70, { competition: 'One League' }),
  ];
  const ticket = buildMarketTicket(fixtures, 'conservative', {
    nowMs: NOW,
    maxLegsPerLeague: 3,
  });
  assert.equal(ticket, null);
});

test('portfolio tiers are deterministic and never share a match', () => {
  const fixtures = [
    pricedFixture('401', 1.35, 70),
    pricedFixture('402', 1.35, 70),
    pricedFixture('403', 1.35, 70),
    pricedFixture('404', 1.7, 60),
    pricedFixture('405', 1.3, 75),
    pricedFixture('406', 1.5, 68),
  ];

  const portfolio = buildMarketTicketPortfolio(fixtures, { nowMs: NOW });
  const again = buildMarketTicketPortfolio(fixtures, { nowMs: NOW });
  assert.ok(portfolio.conservative, 'expected a conservative tier');
  assert.ok(portfolio.balanced, 'expected a balanced tier');

  assert.deepEqual(
    portfolio.conservative?.legs.map((leg) => leg.fixtureId),
    again.conservative?.legs.map((leg) => leg.fixtureId)
  );
  assert.deepEqual(
    portfolio.balanced?.legs.map((leg) => leg.fixtureId),
    again.balanced?.legs.map((leg) => leg.fixtureId)
  );

  const conservativeMatches = new Set(
    portfolio.conservative.legs.map((leg) => leg.fixtureId)
  );
  for (const leg of portfolio.balanced.legs) {
    assert.equal(
      conservativeMatches.has(leg.fixtureId),
      false,
      'a match may appear on only one published tier'
    );
  }
  assert.ok(
    portfolio.conservative.combinedOdds >=
      CONSERVATIVE_SPEC.minCombinedOdds &&
      portfolio.conservative.combinedOdds <=
        CONSERVATIVE_SPEC.maxCombinedOdds
  );
  assert.ok(
    portfolio.balanced.combinedOdds >= BALANCED_SPEC.minCombinedOdds &&
      portfolio.balanced.combinedOdds <= BALANCED_SPEC.maxCombinedOdds
  );
});

test('a market-priced guard discloses negative EV instead of withholding the ticket', () => {
  const legs = ['a', 'b', 'c'].map((id) =>
    makeLeg(id, `${id}-1x2-h`, 1.35, { fairProbability: 55 })
  );

  const legacy = guardTicket(legs);
  assert.equal(legacy.recommended, false);
  assert.equal(legacy.marketPriced, undefined);

  const market = guardTicket(legs, { marketTier: 'conservative' });
  assert.equal(market.recommended, true);
  assert.equal(market.marketPriced, true);
  assert.equal(market.marketTier, 'conservative');
  assert.equal(market.legs.length, 3);
  assert.equal(market.trimmedCount, 0);
  assert.ok(market.economics.edgePts < 0);
  assert.ok((market.averageMargin ?? 0) > 20);
  assert.match(market.reason, /not a positive-edge recommendation/);
  assert.match(market.reason, /Average bookmaker margin paid per leg/);
});

test('a market-priced ticket edited past three legs uses the wide-research verdict', () => {
  const legs = ['a', 'b', 'c', 'd'].map((id) =>
    makeLeg(id, `${id}-1x2-h`, 1.35, { fairProbability: 55 })
  );
  const guard = guardTicket(legs, {
    marketTier: 'conservative',
    wideResearchSlip: true,
  });
  assert.equal(guard.recommended, false);
  assert.equal(guard.marketPriced, undefined);
  assert.equal(guard.legs.length, 4);
  assert.match(guard.reason, /Wide research ticket/);
});

test('market-priced leg refs bypass the legacy fair-floor and framework gates', () => {
  const fixtures = [
    pricedFixture('501', 1.35, 55),
    pricedFixture('502', 1.35, 55),
    pricedFixture('503', 1.35, 55),
  ];
  const refs = fixtures.map((fixture) => ({
    fixtureId: fixture.id,
    marketId: fixture.markets[0].id,
  }));

  assert.equal(buildLegsFromRefs(fixtures, refs).length, 0);
  assert.equal(
    buildLegsFromRefs(fixtures, refs, { marketPriced: true }).length,
    3
  );
});

test('market tier presets stay out of the legacy replay variants', () => {
  assert.equal(isMarketTicketTierId('conservative'), true);
  assert.equal(isMarketTicketTierId('balanced'), true);
  assert.equal(isMarketTicketTierId('legacy'), false);

  const conservative = TICKET_SHAPES.find(
    (shape) => shape.marketTier === 'conservative'
  );
  const balanced = TICKET_SHAPES.find(
    (shape) => shape.marketTier === 'balanced'
  );
  assert.ok(conservative);
  assert.ok(balanced);
  assert.equal(matchTicketShape('probability', 2.0, null), null);
  assert.equal(
    matchTicketShape('probability', 2.0, 'conservative')?.id,
    'market-conservative'
  );
  assert.equal(
    matchTicketShape('probability', 3.0, 'balanced')?.id,
    'market-balanced'
  );

  const variants = buildTicketVariants('balanced', 2.8, 3);
  assert.equal(
    variants.shapes.some((shape) => shape.id.includes('market')),
    false
  );
});
