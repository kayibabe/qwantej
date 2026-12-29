import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MAX_RECOMMENDED_LEGS,
  guardTicket,
  recommendedLegCap,
  ticketEconomics,
} from './ticketGuard.ts';
import { makeLeg } from './testFactories.ts';

function legs(count: number, odds: number, fairProbability: number) {
  return Array.from({ length: count }, (_, index) =>
    makeLeg(`f${index}`, `f${index}-1x2-h`, odds, { fairProbability })
  );
}

const MARKET_FAMILIES = [
  { suffix: '1x2-h', marketType: '1X2' as const, marketLabel: 'Home Win' },
  { suffix: 'ou-u25', marketType: 'Goals' as const, marketLabel: 'Under 2.5 Goals' },
  { suffix: 'btts-yes', marketType: 'BTTS' as const, marketLabel: 'BTTS Yes' },
] as const;

/** Legs that satisfy the exposure policy while keeping one odds/probability. */
function spreadLegs(count: number, odds: number, fairProbability: number) {
  return Array.from({ length: count }, (_, index) => {
    const family = MARKET_FAMILIES[index % MARKET_FAMILIES.length]!;
    const fixtureId = `f${index}`;
    return makeLeg(fixtureId, `${fixtureId}-${family.suffix}`, odds, {
      fairProbability,
      competition: `League ${Math.floor(index / 2)}`,
      marketType: family.marketType,
      marketLabel: family.marketLabel,
    });
  });
}

test('research mode keeps short prices but still applies the policy leg cap', () => {
  const shortLegs = legs(8, 1.12, 85);
  const normal = guardTicket(shortLegs);
  const research = guardTicket(shortLegs, { researchMode: true, maxLegs: 8 });

  // 85% average clears the sixth-leg exception, but never the seventh.
  assert.ok(normal.legs.length <= 6);
  assert.equal(normal.legs.length, 6);
  assert.equal(research.legs.length, 6);
  assert.equal(research.recommended, false);
  assert.match(research.reason, /not a recommendation/);
  assert.equal(research.economics.legCount, 6);
});

test('a wide research ticket keeps every leg and never claims a recommendation', () => {
  const wideLegs = legs(8, 1.5, 66);
  const result = guardTicket(wideLegs, { wideResearchSlip: true });

  assert.equal(result.originalLegCount, 8);
  assert.equal(result.legs.length, 8);
  assert.equal(result.trimmedCount, 0);
  assert.equal(result.economics.legCount, 8);
  assert.equal(result.recommended, false);
  assert.match(result.reason, /Wide research ticket/);
  assert.doesNotMatch(result.reason, /Capped/);
});

test('an open-ended ticket is graded whole instead of trimmed', () => {
  const openLegs = legs(6, 1.8, 60);
  const result = guardTicket(openLegs, { keepAllLegs: true });

  assert.equal(result.legs.length, 6);
  assert.equal(result.trimmedCount, 0);
  assert.equal(result.economics.legCount, 6);
  assert.equal(result.recommended, false);
  assert.match(result.reason, /past the 5-leg recommendation/);
  assert.doesNotMatch(result.reason, /Capped at/);
});

test('ticket economics removes the margin and reports the compounded overround', () => {
  const economics = ticketEconomics(legs(2, 1.5, 60));

  assert.equal(economics.legCount, 2);
  assert.equal(economics.totalOdds, 2.25);
  assert.equal(economics.fairChance, 36);
  assert.equal(economics.breakEvenChance, 44.4);
  assert.equal(economics.edgePts, -8.4);
  assert.equal(economics.expectedRoi, -19);
  assert.equal(economics.combinedOverround, 1.23);
  assert.equal(economics.basis, 'fair');
});

test('missing fair prices fall back to implied and say so', () => {
  const economics = ticketEconomics(legs(2, 1.5, 60).map((leg) => ({
    ...leg,
    fairProbability: undefined,
  })));

  assert.equal(economics.basis, 'implied');
  assert.equal(economics.fairChance, 44.5);
  assert.equal(economics.edgePts, 0.1);
});

test('an implied-basis ticket is never recommended, even at a nominal edge', () => {
  const result = guardTicket(
    legs(2, 1.5, 60).map((leg) => ({ ...leg, fairProbability: undefined }))
  );

  assert.equal(result.economics.basis, 'implied');
  assert.equal(result.recommended, false);
  assert.match(result.reason, /includes the bookmaker margin/);
});

test('high-probability ultra-short legs allow the sixth-leg exception', () => {
  assert.equal(recommendedLegCap(legs(8, 1.07, 93)), 6);
});

test('the cap holds normally priced legs to five selections', () => {
  assert.equal(recommendedLegCap(legs(8, 1.5, 66)), 5);
});

test('the cap never pads a ticket that is already short', () => {
  assert.equal(recommendedLegCap(legs(2, 1.5, 66)), 2);
  assert.equal(recommendedLegCap(legs(1, 1.5, 66)), 1);
});

test('one long price cannot unlock a sixth leg on ultra-short legs', () => {
  const mixed = [
    ...legs(5, 1.1, 90),
    makeLeg('long', 'long-1x2-h', 5, { fairProbability: 20 }),
  ];

  // The first six average below 85%, so the sixth leg is not admitted.
  assert.equal(recommendedLegCap(mixed), 5);

  const result = guardTicket(mixed);
  assert.equal(result.legs.length, 5);
  assert.ok(result.legs.every((leg) => leg.odds === 1.1));
});

test('guarding an eight-leg ticket trims it to six and explains why', () => {
  const result = guardTicket(legs(8, 1.07, 93));

  assert.equal(result.originalLegCount, 8);
  assert.equal(result.legs.length, 6);
  assert.equal(result.trimmedCount, 2);
  assert.equal(result.recommended, false);
  assert.match(result.reason, /Capped at 6 legs/);
});

test('guarding an eight-leg ticket trims it to the five-leg maximum', () => {
  const result = guardTicket(legs(8, 1.5, 66));

  assert.equal(result.legs.length, MAX_RECOMMENDED_LEGS);
  assert.equal(result.trimmedCount, 3);
});

test('a negative-EV ticket is never labelled recommended', () => {
  const result = guardTicket(spreadLegs(3, 2, 50));

  assert.equal(result.economics.edgePts, 0);
  assert.equal(result.recommended, false);
  assert.match(result.reason, /negative-EV/);
});

test('a positive-EV ticket below the fair-probability floor is not recommended', () => {
  const result = guardTicket(spreadLegs(3, 2, 60));

  assert.ok(result.economics.edgePts > 0);
  assert.equal(result.recommended, false);
  assert.match(result.reason, /at least 70%/);
});

test('a ticket that genuinely beats fair keeps the recommended label', () => {
  const result = guardTicket(spreadLegs(3, 2, 75));

  assert.ok(result.economics.edgePts > 0);
  assert.equal(result.legEvGatePassed, true);
  assert.equal(result.exposureOk, true);
  assert.ok((result.jointProbability ?? 0) >= 20);
  assert.ok((result.ticketEv ?? 0) >= 0.05);
  assert.equal(result.recommended, true);
  assert.equal(result.stakePct, 1);
  assert.match(result.reason, /beats fair/);
});

test('the suggested stake respects the daily cap and a lottery keeps only the tiny stake', () => {
  const dailyCapped = guardTicket(spreadLegs(3, 2, 75), {
    dailyStakeUsedPct: 0.0285,
  });
  assert.ok(Math.abs((dailyCapped.stakePct ?? 0) - 0.15) < 1e-9);

  const lottery = guardTicket(spreadLegs(2, 10, 15));
  assert.equal(lottery.lottery, true);
  assert.equal(lottery.recommended, false);
  assert.equal(lottery.stakePct, 0.25);
  assert.match(lottery.reason, /Small lottery ticket/);
});

test('a ticket failing the exposure policy withholds the recommendation', () => {
  const result = guardTicket(legs(3, 2, 75));

  assert.equal(result.exposureOk, false);
  assert.equal(result.recommended, false);
  assert.match(result.reason, /Exposure policy/);
});

test('a leg failing the hard EV gate withholds the recommendation', () => {
  const result = guardTicket([
    ...spreadLegs(2, 2, 75),
    makeLeg('f2', 'f2-btts-yes', 1.5, {
      fairProbability: 75,
      competition: 'League 1',
      marketType: 'BTTS',
      marketLabel: 'BTTS Yes',
    }),
  ]);

  // 0.75 × 1.50 − 1 = +12.5% is positive; this leg clears the gate. Lower it
  // to a price where the model edge is below 4% to fail the hard gate.
  assert.equal(result.legEvGatePassed, true);

  const failing = guardTicket([
    ...spreadLegs(2, 2, 75),
    makeLeg('f2', 'f2-btts-yes', 1.34, {
      fairProbability: 75,
      competition: 'League 1',
      marketType: 'BTTS',
      marketLabel: 'BTTS Yes',
    }),
  ]);
  assert.equal(failing.legEvGatePassed, false);
  assert.equal(failing.recommended, false);
  assert.match(failing.reason, /hard p × odds − 1/);
});

test('locked selections survive the trim', () => {
  const legsWithLocks = legs(7, 1.5, 66).map((leg, index) => ({
    ...leg,
    locked: index >= 5,
  }));

  const result = guardTicket(legsWithLocks, { preserveLocked: true });

  assert.equal(result.legs.length, 5);
  assert.equal(result.legs.filter((leg) => leg.locked).length, 2);
  assert.ok(result.legs.some((leg) => !leg.locked));
});

test('locks cannot lift the ticket above the cap', () => {
  const allLocked = legs(7, 1.5, 66).map((leg) => ({ ...leg, locked: true }));

  const result = guardTicket(allLocked, { preserveLocked: true });

  assert.equal(result.legs.length, 5);
  assert.ok(result.legs.every((leg) => leg.locked));
});

test('an empty ticket has no economics and is not recommended', () => {
  const result = guardTicket([]);

  assert.deepEqual(result.legs, []);
  assert.equal(result.recommended, false);
  assert.equal(result.economics.legCount, 0);
  assert.equal(result.reason, 'No selections yet.');
});
