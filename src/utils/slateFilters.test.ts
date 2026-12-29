import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_SLATE_FILTERS,
  bestModelEdge,
  boardMarketPool,
  countAngleBands,
  countCoverBands,
  countMarketFairBands,
  countMarketSelections,
  countMarketTypes,
  countModelEdges,
  countNoteBands,
  countSharedSlateFilters,
  countSlateFilters,
  coverConfidence,
  filterSlate,
  hasMarketFilters,
  MARKET_FILTERS,
  matchingMarkets,
  matchesSlateFilters,
  noteConfidence,
  parseOddsInput,
  qualifyingMarket,
  SELECTION_FILTER_KEYS,
  SELECTION_FILTERS,
  toSlateFilters,
} from './slateFilters.ts';
import type { SlateFilters } from './slateFilters.ts';
import { DEFAULT_SLATE_FILTER_STATE } from './slateFilterState.ts';
import {
  inMarketFairBands,
  marketFairBandFor,
} from './marketFairBands.ts';
import { buildRecommendedAngle } from './recommendedAngle.ts';
import { withFairProbabilities } from './probability.ts';
import { makeFixture, makeMarket } from './testFactories.ts';

const filters = (overrides: Partial<SlateFilters> = {}): SlateFilters => ({
  ...DEFAULT_SLATE_FILTERS,
  ...overrides,
});

/** Angle resolver used by `filterSlate`, mirroring the board. */
const angleFor = (fixture: ReturnType<typeof makeFixture>) =>
  buildRecommendedAngle(fixture, 'balanced');

/** A fixture whose recommended pick is a priced 1X2 home win. */
const homePickFixture = (id: string, odds = 1.4) =>
  makeFixture({
    id,
    markets: withFairProbabilities([
      makeMarket(`${id}-1x2-h`, odds, '1X2', 'Home Win'),
      makeMarket(`${id}-1x2-d`, 6.0, '1X2', 'Draw'),
      makeMarket(`${id}-1x2-a`, 12.0, '1X2', 'Away Win'),
    ]),
    recommendedPickId: `${id}-1x2-h`,
  });

test('default filters keep every fixture, priced or not', () => {
  const priced = homePickFixture('a');
  const unpriced = makeFixture({ id: 'b', markets: [] });

  assert.deepEqual(
    filterSlate([priced, unpriced], DEFAULT_SLATE_FILTERS, angleFor).map(
      (fixture) => fixture.id
    ),
    ['a', 'b']
  );
});

test('the qualifying market is the best price of the chosen type', () => {
  const fixture = makeFixture({
    id: 'f',
    markets: [
      makeMarket('f-1x2-h', 2.5, '1X2', 'Home Win'),
      makeMarket('f-ou-15', 1.2, 'Goals', 'Over 1.5 Goals'),
      makeMarket('f-btts-y', 1.9, 'BTTS', 'BTTS Yes'),
    ],
  });

  assert.equal(qualifyingMarket(fixture, 'all')?.id, 'f-ou-15');
  assert.equal(qualifyingMarket(fixture, '1X2')?.id, 'f-1x2-h');
  assert.equal(qualifyingMarket(fixture, 'Goals')?.id, 'f-ou-15');
  assert.equal(qualifyingMarket(fixture, 'Draw No Bet'), null);
});

test('the angle filter follows the fixture confidence band', () => {
  const strong = homePickFixture('strong', 1.2);
  const longShot = homePickFixture('long', 3.2);

  const high = filterSlate(
    [strong, longShot],
    filters({ angle: 'High' }),
    angleFor
  );
  assert.deepEqual(
    high.map((fixture) => fixture.id),
    ['strong']
  );

  const speculative = filterSlate(
    [strong, longShot],
    filters({ angle: 'Speculative' }),
    angleFor
  );
  assert.deepEqual(
    speculative.map((fixture) => fixture.id),
    ['long']
  );
});

test('a market type filter requires a priced outcome of that type', () => {
  const goalsOnly = makeFixture({
    id: 'goals',
    markets: [makeMarket('goals-ou-15', 1.3, 'Goals', 'Over 1.5 Goals')],
  });
  const homeOnly = homePickFixture('home');

  const result = filterSlate(
    [goalsOnly, homeOnly],
    filters({ marketType: '1X2' }),
    angleFor
  );
  assert.deepEqual(
    result.map((fixture) => fixture.id),
    ['home']
  );

  // An unpriced fixture never satisfies a specific type.
  assert.equal(
    matchesSlateFilters(
      makeFixture({ id: 'empty', markets: [] }),
      filters({ marketType: 'Goals' }),
      null
    ),
    false
  );
});

test('the probability floor reads the best price of the selected type', () => {
  const fixture = makeFixture({
    id: 'f',
    markets: withFairProbabilities([
      makeMarket('f-1x2-h', 2.0, '1X2', 'Home Win'),
      makeMarket('f-ou-15', 1.2, 'Goals', 'Over 1.5 Goals'),
    ]),
  });

  // Over 1.5 Goals is ~80% fair, so a 70% floor passes on Goals...
  assert.equal(
    matchesSlateFilters(
      fixture,
      filters({ marketType: 'Goals', minProbability: 70 }),
      null
    ),
    true
  );

  // ...while the 1X2 side sits near 50%, so the same floor rejects it.
  assert.equal(
    matchesSlateFilters(
      fixture,
      filters({ marketType: '1X2', minProbability: 70 }),
      null
    ),
    false
  );
});

test('the price band applies to the same qualifying market', () => {
  const fixture = makeFixture({
    id: 'f',
    markets: [
      makeMarket('f-1x2-h', 2.4, '1X2', 'Home Win'),
      makeMarket('f-ou-15', 1.2, 'Goals', 'Over 1.5 Goals'),
    ],
  });

  // Best price overall is 1.20, so a 2.00 floor rejects the fixture.
  assert.equal(
    matchesSlateFilters(fixture, filters({ minOdds: 2 }), null),
    false
  );

  // Narrowed to 1X2, the 2.40 price clears the floor and the 2.60 cap.
  assert.equal(
    matchesSlateFilters(
      fixture,
      filters({ marketType: '1X2', minOdds: 2, maxOdds: 2.6 }),
      null
    ),
    true
  );

  assert.equal(
    matchesSlateFilters(
      fixture,
      filters({ marketType: '1X2', minOdds: 2.5 }),
      null
    ),
    false
  );
});

test('filters combine and unpriced fixtures drop out with a price floor', () => {
  const solid = homePickFixture('solid', 1.65);
  const unpriced = makeFixture({ id: 'unpriced', markets: [] });

  const kept = filterSlate(
    [solid, unpriced],
    filters({ marketType: '1X2', minProbability: 50, minOdds: 1.2 }),
    angleFor
  );

  assert.deepEqual(
    kept.map((fixture) => fixture.id),
    ['solid']
  );
});

test('facet counts use fixtures, not individual markets', () => {
  const fixture = makeFixture({
    id: 'f',
    markets: [
      makeMarket('f-1x2-h', 1.5, '1X2', 'Home Win'),
      makeMarket('f-1x2-d', 4.0, '1X2', 'Draw'),
      makeMarket('f-1x2-a', 6.0, '1X2', 'Away Win'),
      makeMarket('f-ou-25', 1.9, 'Goals', 'Over 2.5 Goals'),
    ],
  });
  const unpriced = makeFixture({
    id: 'u',
    markets: [makeMarket('u-1x2-h', 1)],
  });

  const counts = countMarketTypes([fixture, unpriced]);
  assert.equal(counts['1X2'], 1);
  assert.equal(counts.Goals, 1);
  assert.equal(counts.BTTS, 0);
});

test('angle facet counts match the bands the filter uses', () => {
  const strong = homePickFixture('strong', 1.2);
  const longShot = homePickFixture('long', 3.2);
  const counts = countAngleBands([strong, longShot], angleFor);

  assert.equal(counts.High, 1);
  assert.equal(counts.Speculative, 1);
  assert.equal(counts.Solid, 0);
});

/** A risky recommended pick with a much safer cover of another market type. */
const coveredFixture = (id: string) =>
  makeFixture({
    id,
    markets: [
      {
        ...makeMarket(`${id}-1x2-h`, 2.5, '1X2', 'Home Win'),
        fairProbability: 45,
      },
      {
        ...makeMarket(`${id}-ou-u25`, 1.2, 'Goals', 'Under 2.5 Goals'),
        fairProbability: 75,
      },
    ],
    recommendedPickId: `${id}-1x2-h`,
  });

/** A fixture whose stored analyst advice resolves to a known market. */
const notedFixture = (id: string, noteProbability: number) =>
  makeFixture({
    id,
    modelAdvice: 'Model leans Home',
    analystNoteMarketId: `${id}-1x2-h`,
    markets: [
      {
        ...makeMarket(`${id}-1x2-h`, 2, '1X2', 'Home Win'),
        fairProbability: noteProbability,
      },
    ],
  });

test('the cover filter follows the safer cover band', () => {
  const covered = coveredFixture('covered');
  const noCover = homePickFixture('plain', 1.2);

  assert.equal(coverConfidence(angleFor(covered)), 'High');
  assert.equal(coverConfidence(angleFor(noCover)), null);
  assert.deepEqual(
    filterSlate([covered, noCover], filters({ cover: 'High' }), angleFor).map(
      (fixture) => fixture.id
    ),
    ['covered']
  );
  assert.equal(
    matchesSlateFilters(noCover, filters({ cover: 'High' }), angleFor(noCover)),
    false
  );

  const counts = countCoverBands([covered, noCover], angleFor);
  assert.deepEqual(counts, {
    High: 1,
    Solid: 0,
    Moderate: 0,
    Speculative: 0,
  });
});

test('the note filter follows the band of the note market', () => {
  const highNote = notedFixture('high-note', 75);
  const solidNote = notedFixture('solid-note', 60);

  assert.equal(noteConfidence(highNote), 'High');
  assert.equal(noteConfidence(solidNote), 'Solid');
  assert.deepEqual(
    filterSlate(
      [highNote, solidNote],
      filters({ note: 'High' }),
      angleFor
    ).map((fixture) => fixture.id),
    ['high-note']
  );
  assert.deepEqual(
    filterSlate([highNote, solidNote], filters(), angleFor).map(
      (fixture) => fixture.id
    ),
    ['high-note', 'solid-note']
  );
  assert.deepEqual(countNoteBands([highNote, solidNote]), {
    High: 1,
    Solid: 1,
    Moderate: 0,
    Speculative: 0,
  });
});

test('a fresher note market is what the note filter judges', () => {
  const fixture = notedFixture('fresh', 60);
  const freshMarket = {
    ...makeMarket('fresh-ou-25', 1.3, 'Goals', 'Over 2.5 Goals'),
    fairProbability: 80,
  };

  assert.equal(noteConfidence(fixture), 'Solid');
  assert.equal(noteConfidence(fixture, freshMarket), 'High');
  assert.equal(
    matchesSlateFilters(
      fixture,
      filters({ note: 'High' }),
      angleFor(fixture),
      Date.now(),
      freshMarket
    ),
    true
  );
  assert.equal(
    matchesSlateFilters(fixture, filters({ note: 'High' }), angleFor(fixture)),
    false
  );
});

test('a note without a resolvable market sits in no band', () => {
  const ambiguous = makeFixture({
    id: 'ambiguous',
    modelAdvice: 'Use Double Chance or Over 1.5 Goals — check the team news.',
    markets: [makeMarket('ambiguous-1x2-h', 2, '1X2', 'Home Win')],
  });

  assert.equal(noteConfidence(ambiguous), null);
  assert.equal(countNoteBands([ambiguous]).High, 0);
  assert.deepEqual(
    filterSlate([ambiguous], filters({ note: 'High' }), angleFor),
    []
  );
});

test('typed prices parse defensively', () => {
  assert.equal(parseOddsInput(''), 0);
  assert.equal(parseOddsInput('  '), 0);
  assert.equal(parseOddsInput('1'), 0);
  assert.equal(parseOddsInput('abc'), 0);
  assert.equal(parseOddsInput('1,85'), 1.85);
  assert.equal(parseOddsInput('2.10'), 2.1);
});

/** 1X2 fixture with a controlled de-vigged book and model percentages. */
const edgedFixture = (
  id: string,
  book: { home: number; draw: number; away: number },
  model: { home: number | null; draw: number | null; away: number | null }
) =>
  makeFixture({
    id,
    markets: [
      {
        ...makeMarket(`${id}-1x2-h`, 2.5, '1X2', 'Home Win'),
        fairProbability: book.home,
      },
      {
        ...makeMarket(`${id}-1x2-d`, 3.4, '1X2', 'Draw'),
        fairProbability: book.draw,
      },
      {
        ...makeMarket(`${id}-1x2-a`, 3.6, '1X2', 'Away Win'),
        fairProbability: book.away,
      },
    ],
    modelProbabilities: model,
  });

test('the model edge is the largest model-over-book gap on 1X2', () => {
  const fixture = edgedFixture(
    'edge',
    { home: 45, draw: 30, away: 25 },
    { home: 50, draw: 30, away: 25 }
  );

  assert.deepEqual(bestModelEdge(fixture), { side: 'Home', points: 5 });

  const awayEdge = edgedFixture(
    'away',
    { home: 45, draw: 30, away: 25 },
    { home: 40, draw: 28, away: 40 }
  );
  assert.deepEqual(bestModelEdge(awayEdge), { side: 'Away', points: 15 });
});

test('no model or no comparable price means no model edge', () => {
  const noModel = makeFixture({
    id: 'no-model',
    markets: [makeMarket('no-model-1x2-h', 2.5)],
  });
  assert.equal(bestModelEdge(noModel), null);

  const noPrice = makeFixture({
    id: 'no-price',
    markets: [],
    modelProbabilities: { home: 60, draw: 25, away: 15 },
  });
  assert.equal(bestModelEdge(noPrice), null);
});

test('the model-edge filter uses the best side', () => {
  const fixture = edgedFixture(
    'edge',
    { home: 45, draw: 30, away: 25 },
    { home: 50, draw: 31, away: 24 }
  );

  assert.equal(
    matchesSlateFilters(fixture, filters({ minModelEdge: 5 }), null),
    true
  );
  assert.equal(
    matchesSlateFilters(fixture, filters({ minModelEdge: 6 }), null),
    false
  );
  // A fixture without a model can never clear a positive edge filter.
  assert.equal(
    matchesSlateFilters(
      makeFixture({ id: 'plain', markets: [makeMarket('plain-1x2-h', 2.5)] }),
      filters({ minModelEdge: 3 }),
      null
    ),
    false
  );
});

test('model-edge facet counts stack thresholds', () => {
  const five = edgedFixture(
    'five',
    { home: 45, draw: 30, away: 25 },
    { home: 50, draw: 30, away: 25 }
  );
  const twelve = edgedFixture(
    'twelve',
    { home: 45, draw: 30, away: 25 },
    { home: 57, draw: 30, away: 25 }
  );

  const counts = countModelEdges([five, twelve]);
  assert.equal(counts[3], 2);
  assert.equal(counts[5], 2);
  assert.equal(counts[10], 1);
});

test('the kickoff window only keeps matches about to start', () => {
  const now = Date.UTC(2026, 10, 18, 12, 0, 0);
  const minutes = (value: number) => value * 60 * 1000;

  const soon = makeFixture({
    id: 'soon',
    kickoffTimestamp: now + minutes(90),
  });
  const later = makeFixture({
    id: 'later',
    kickoffTimestamp: now + minutes(180),
  });
  const past = makeFixture({
    id: 'past',
    kickoffTimestamp: now - minutes(30),
  });
  const unknown = makeFixture({ id: 'unknown', kickoffTimestamp: undefined });

  const twoHours = filterSlate(
    [soon, later, past, unknown],
    filters({ kickoffWindowHours: 2 }),
    angleFor,
    now
  );
  assert.deepEqual(
    twoHours.map((fixture) => fixture.id),
    ['soon']
  );

  const sixHours = filterSlate(
    [soon, later, past, unknown],
    filters({ kickoffWindowHours: 6 }),
    angleFor,
    now
  );
  assert.deepEqual(
    sixHours.map((fixture) => fixture.id),
    ['soon', 'later']
  );
});

test('a kickoff window keeps an unpriced fixture that has not started', () => {
  const now = Date.UTC(2026, 10, 18, 12, 0, 0);
  const unpricedSoon = makeFixture({
    id: 'unpriced-soon',
    markets: [],
    kickoffTimestamp: now + 30 * 60 * 1000,
  });

  assert.equal(
    matchesSlateFilters(
      unpricedSoon,
      filters({ kickoffWindowHours: 2 }),
      null,
      now
    ),
    true
  );
});

test('with no market chips every published outcome stays on the card', () => {
  const fixture = makeFixture({
    id: 'f',
    markets: [
      makeMarket('f-1x2-h', 1.33, '1X2', 'Home Win'),
      makeMarket('f-btts-y', 1.62, 'BTTS', 'BTTS Yes'),
      makeMarket('f-1x2-a', 6.5, '1X2', 'Away Win'),
    ],
  });

  assert.equal(hasMarketFilters(filters()), false);
  assert.deepEqual(
    matchingMarkets(fixture, filters()).map((market) => market.id),
    ['f-1x2-h', 'f-btts-y', 'f-1x2-a']
  );
});

test('the probability floor narrows the tiles, not just the matches', () => {
  const fixture = makeFixture({
    id: 'f',
    markets: [
      makeMarket('f-1x2-h', 1.33, '1X2', 'Home Win'),
      makeMarket('f-btts-y', 1.62, 'BTTS', 'BTTS Yes'),
      makeMarket('f-1x2-a', 6.5, '1X2', 'Away Win'),
    ],
  });

  assert.equal(hasMarketFilters(filters({ minProbability: 70 })), true);
  assert.deepEqual(
    matchingMarkets(fixture, filters({ minProbability: 70 })).map(
      (market) => market.id
    ),
    ['f-1x2-h']
  );
});

test('tile filters stack type, probability and price band', () => {
  const fixture = makeFixture({
    id: 'f',
    markets: [
      makeMarket('f-1x2-h', 1.33, '1X2', 'Home Win'),
      makeMarket('f-1x2-a', 6.5, '1X2', 'Away Win'),
      makeMarket('f-btts-y', 1.62, 'BTTS', 'BTTS Yes'),
      makeMarket('f-ou-15', 1.2, 'Goals', 'Over 1.5 Goals'),
    ],
  });

  assert.deepEqual(
    matchingMarkets(
      fixture,
      filters({ marketType: '1X2', minOdds: 1.5, maxOdds: 7 })
    ).map((market) => market.id),
    ['f-1x2-a']
  );
});

test('an unpriced tile never survives a market chip', () => {
  const fixture = makeFixture({
    id: 'f',
    markets: [
      { ...makeMarket('f-1x2-h', 1), fairProbability: 90 },
      makeMarket('f-ou-15', 1.2, 'Goals', 'Over 1.5 Goals'),
    ],
  });

  assert.deepEqual(
    matchingMarkets(fixture, filters({ marketType: '1X2' })),
    []
  );
});

/** Board shortlist hides unders; the full captured ladder keeps them. */
const ladderFixture = () =>
  makeFixture({
    id: 'f',
    recommendedPickId: 'f-1x2-h',
    markets: [makeMarket('f-1x2-h', 1.4, '1X2', 'Home Win')],
    allMarkets: [
      makeMarket('f-1x2-h', 1.4, '1X2', 'Home Win'),
      makeMarket('f-ou-u25', 1.6, 'Goals', 'Under 2.5 Goals'),
      makeMarket('f-ou-u55', 1.05, 'Goals', 'Under 5.5 Goals'),
    ],
  });

test('selection filters reach the held-back under-goals lines', () => {
  const fixture = ladderFixture();
  const under25 = filters({ marketSelections: ['GOALS-U2.5'] });

  assert.deepEqual(
    matchingMarkets(fixture, under25).map((market) => market.id),
    ['f-ou-u25']
  );
  assert.equal(qualifyingMarket(fixture, 'all', ['GOALS-U2.5'])?.id, 'f-ou-u25');
  assert.equal(countMarketSelections([fixture])['GOALS-U2.5'], 1);
  assert.equal(matchesSlateFilters(fixture, under25, null), true);
  assert.equal(
    matchesSlateFilters(
      fixture,
      filters({ marketSelections: ['GOALS-U3.5'] }),
      null
    ),
    false
  );
});

test('the default grid shows every priced market on the full ladder', () => {
  const fixture = makeFixture({
    id: 'f',
    status: 'Scheduled',
    markets: [
      makeMarket('f-1x2-h', 1.6, '1X2', 'Home Win'),
      makeMarket('f-ou-25', 1.9, 'Goals', 'Over 2.5 Goals'),
      makeMarket('f-btts-yes', 1.8, 'BTTS', 'BTTS Yes'),
    ],
    allMarkets: [
      makeMarket('f-1x2-h', 1.6, '1X2', 'Home Win'),
      makeMarket('f-ou-25', 1.9, 'Goals', 'Over 2.5 Goals'),
      makeMarket('f-btts-yes', 1.8, 'BTTS', 'BTTS Yes'),
      makeMarket('f-1x2-d', 3.4, '1X2', 'Draw'),
      makeMarket('f-dc-1x', 1.25, 'Double Chance', '1X (Home or Draw)'),
      makeMarket('f-dc-x2', 1.7, 'Double Chance', 'X2 (Draw or Away)'),
      makeMarket('f-dc-12', 1.35, 'Double Chance', '12 (Home or Away)'),
      makeMarket('f-ou-15', 1.3, 'Goals', 'Over 1.5 Goals'),
      makeMarket('f-ou-u25', 1.9, 'Goals', 'Under 2.5 Goals'),
      makeMarket('f-ou-35', 3.2, 'Goals', 'Over 3.5 Goals'),
      makeMarket('f-ou-u35', 1.35, 'Goals', 'Under 3.5 Goals'),
      makeMarket('f-btts-no', 2.0, 'BTTS', 'BTTS No'),
      makeMarket('f-dnb-h', 1.9, 'Draw No Bet', 'Home DNB'),
      makeMarket('f-dnb-a', 2.4, 'Draw No Bet', 'Away DNB'),
    ],
  });

  const allIds = [
    'f-1x2-h',
    'f-ou-25',
    'f-btts-yes',
    'f-1x2-d',
    'f-dc-1x',
    'f-dc-x2',
    'f-dc-12',
    'f-ou-15',
    'f-ou-u25',
    'f-ou-35',
    'f-ou-u35',
    'f-btts-no',
    'f-dnb-h',
    'f-dnb-a',
  ];
  assert.deepEqual(
    matchingMarkets(fixture, filters()).map((market) => market.id),
    allIds,
    'scheduled fixtures expose the full ladder'
  );
  assert.equal(
    matchingMarkets(fixture, filters({ minProbability: 60 })).some(
      (market) => market.id === 'f-ou-u35'
    ),
    true,
    'a probability filter keeps the full ladder in its display pool'
  );
  assert.deepEqual(
    matchingMarkets(
      makeFixture({
        id: 'f',
        status: 'Finished',
        score: { home: 2, away: 1 },
        markets: fixture.markets,
        allMarkets: fixture.allMarkets,
      }),
      filters()
    ).map((market) => market.id),
    allIds,
    'finished fixtures expose the same full ladder'
  );
});

test('a legacy archive without allMarkets falls back to its shortlist', () => {
  const fixture = makeFixture({
    id: 'f',
    markets: [
      makeMarket('f-1x2-h', 1.6, '1X2', 'Home Win'),
      makeMarket('f-ou-25', 1.9, 'Goals', 'Over 2.5 Goals'),
    ],
  });

  assert.deepEqual(
    matchingMarkets(fixture, filters()).map((market) => market.id),
    ['f-1x2-h', 'f-ou-25']
  );
});

test('market chips are the exact outcome-level drill-down, in order', () => {
  assert.deepEqual(
    MARKET_FILTERS.map((selection) => selection.label),
    [
      'Home Win',
      'Away Win',
      'Over 1.5 Goals',
      'Over 2.5 Goals',
      'Over 3.5 Goals',
      'Over 4.5 Goals',
      'Under 1.5 Goals',
      'Under 2.5 Goals',
      'Under 3.5 Goals',
      'Under 4.5 Goals',
      'BTTS Yes',
      'BTTS No',
      '1X (Home or Draw)',
      'X (Draw)',
      '12 (Home or Away)',
      'X2 (Draw or Away)',
      '1 (DNB)',
      '2 (DNB)',
    ]
  );
  assert.equal(new Set(MARKET_FILTERS.map((s) => s.key)).size, 18);
});

test('half-time goal ladders never become a slate filter or qualifying pick', () => {
  const fixture = makeFixture({
    id: 'f',
    markets: [makeMarket('f-1x2-h', 1.4, '1X2', 'Home Win')],
    allMarkets: [
      makeMarket('f-1x2-h', 1.4, '1X2', 'Home Win'),
      makeMarket(
        'f-ou-1h-15',
        1.35,
        'Goals',
        'Over 1.5 Goals (1st Half)'
      ),
      makeMarket(
        'f-ou-u2h-25',
        1.25,
        'Goals',
        'Under 2.5 Goals (2nd Half)'
      ),
    ],
  });

  assert.equal(
    SELECTION_FILTER_KEYS.some((key) => key.startsWith('GOALS-1H-') || key.startsWith('GOALS-2H-')),
    false
  );
  assert.equal(SELECTION_FILTERS.length, SELECTION_FILTER_KEYS.length);
  assert.equal(qualifyingMarket(fixture, 'all')?.id, 'f-1x2-h');
  assert.equal(
    qualifyingMarket(fixture, 'Goals', ['GOALS-1H-O1.5']),
    null
  );
  assert.deepEqual(
    boardMarketPool(fixture, filters({ marketSelections: ['GOALS-1H-O1.5'] })),
    []
  );
  assert.deepEqual(
    countMarketSelections([fixture]),
    { '1X2-H': 1 }
  );
});

test('the angle follows the selected markets, including unders', () => {
  const fixture = ladderFixture();
  const pool = boardMarketPool(
    fixture,
    filters({ marketSelections: ['GOALS-U2.5'] })
  );

  assert.deepEqual(pool.map((market) => market.id), ['f-ou-u25']);
  assert.equal(
    buildRecommendedAngle(fixture, 'balanced', pool)?.market.id,
    'f-ou-u25'
  );
});

test('the persisted chips convert to the filter object the board matches', () => {
  const converted = toSlateFilters({
    ...DEFAULT_SLATE_FILTER_STATE,
    angle: 'High',
    marketSelections: ['1X2-H'],
    marketFairBands: ['80-89.9'],
    minProbability: 40,
    minOddsInput: '1.5',
    maxOddsInput: '4',
    minModelEdge: 3,
    kickoffWindowHours: 6,
  });

  assert.equal(converted.angle, 'High');
  assert.deepEqual(converted.marketSelections, ['1X2-H']);
  assert.deepEqual(converted.marketFairBands, ['80-89.9']);
  assert.equal(converted.minProbability, 40);
  assert.equal(converted.minOdds, 1.5);
  assert.equal(converted.maxOdds, 4);
  assert.equal(converted.minModelEdge, 3);
  assert.equal(converted.kickoffWindowHours, 6);
});

test('a half-typed or invalid price is off, not a filter', () => {
  const converted = toSlateFilters({
    ...DEFAULT_SLATE_FILTER_STATE,
    minOddsInput: '1.',
    maxOddsInput: 'abc',
  });

  assert.equal(converted.minOdds, 0);
  assert.equal(converted.maxOdds, 0);
  assert.equal(countSlateFilters(converted), 0);
});

test('the shared filter count ignores the probability basis', () => {
  const count = (overrides: Parameters<typeof toSlateFilters>[0]) =>
    countSlateFilters(toSlateFilters(overrides));

  assert.equal(count(DEFAULT_SLATE_FILTER_STATE), 0);
  assert.equal(
    count({ ...DEFAULT_SLATE_FILTER_STATE, probabilityBasis: 'model' }),
    0
  );
  assert.equal(
    count({
      ...DEFAULT_SLATE_FILTER_STATE,
      minProbability: 30,
      maxOddsInput: '3',
    }),
    2
  );
  assert.equal(
    count({ ...DEFAULT_SLATE_FILTER_STATE, marketFairBands: ['80-89.9'] }),
    1
  );
});

test('the shared slate count includes search, league and match state', () => {
  assert.equal(countSharedSlateFilters(DEFAULT_SLATE_FILTER_STATE), 0);
  assert.equal(
    countSharedSlateFilters({
      ...DEFAULT_SLATE_FILTER_STATE,
      probabilityBasis: 'model',
    }),
    0,
    'the probability basis is a pick-table preference, not fixture narrowing'
  );
  assert.equal(
    countSharedSlateFilters({
      ...DEFAULT_SLATE_FILTER_STATE,
      search: '   ',
    }),
    0,
    'whitespace-only search does not narrow the slate'
  );
  assert.equal(
    countSharedSlateFilters({
      ...DEFAULT_SLATE_FILTER_STATE,
      search: 'Arsenal',
      leagueIds: ['Premier League'],
      status: 'upcoming',
      minProbability: 60,
      minOddsInput: '1.50',
    }),
    5
  );
});

test('market fair band boundaries split the stored one-decimal percentages', () => {
  assert.equal(marketFairBandFor(null), null);
  assert.equal(marketFairBandFor(undefined), null);
  assert.equal(marketFairBandFor(Number.NaN), null);
  assert.equal(marketFairBandFor(49.9), null);
  assert.equal(marketFairBandFor(50), '50-59.9');
  assert.equal(marketFairBandFor(59.9), '50-59.9');
  assert.equal(marketFairBandFor(60), '60-69.9');
  assert.equal(marketFairBandFor(69.9), '60-69.9');
  assert.equal(marketFairBandFor(70), '70-79.9');
  assert.equal(marketFairBandFor(79.9), '70-79.9');
  assert.equal(marketFairBandFor(80), '80-89.9');
  assert.equal(marketFairBandFor(89.9), '80-89.9');
  assert.equal(marketFairBandFor(90), '90-99.9');
  assert.equal(marketFairBandFor(99.9), '90-99.9');
  assert.equal(marketFairBandFor(100), '90-99.9');
  assert.equal(marketFairBandFor(100.1), null);

  assert.equal(inMarketFairBands(85, ['80-89.9']), true);
  assert.equal(inMarketFairBands(85, ['70-79.9']), false);
  assert.equal(inMarketFairBands(null, []), true);
  assert.equal(inMarketFairBands(null, ['80-89.9']), false);
});

const fairBandFixture = () =>
  makeFixture({
    id: 'f-bands',
    markets: [
      { ...makeMarket('f-1x2-h', 1.6, '1X2', 'Home Win'), fairProbability: 58 },
      { ...makeMarket('f-btts-y', 1.8, 'BTTS', 'BTTS Yes'), fairProbability: 58 },
      { ...makeMarket('f-ou-15', 1.25, 'Goals', 'Over 1.5 Goals'), fairProbability: 83 },
      { ...makeMarket('f-ou-25', 1.9, 'Goals', 'Over 2.5 Goals'), fairProbability: 58 },
      { ...makeMarket('f-ou-u25', 1.9, 'Goals', 'Under 2.5 Goals'), fairProbability: 42 },
    ],
  });

test('fair bands narrow Goals selections and leave other families alone', () => {
  const fixture = fairBandFixture();
  const high = filters({ marketFairBands: ['80-89.9'] });

  assert.equal(hasMarketFilters(high), true);
  assert.deepEqual(
    matchingMarkets(fixture, high).map((market) => market.id),
    ['f-1x2-h', 'f-btts-y', 'f-ou-15']
  );
  assert.equal(
    qualifyingMarket(fixture, 'Goals', [], ['80-89.9'])?.id,
    'f-ou-15'
  );
  assert.equal(qualifyingMarket(fixture, 'Goals', [], ['70-79.9']), null);
  assert.equal(
    matchesSlateFilters(
      fixture,
      filters({ marketType: 'Goals', marketFairBands: ['80-89.9'] }),
      null
    ),
    true
  );
  assert.equal(
    matchesSlateFilters(
      fixture,
      filters({ marketType: 'Goals', marketFairBands: ['70-79.9'] }),
      null
    ),
    false
  );
  // With no matching Goal, non-Goals markets still keep the fixture on "all".
  assert.equal(
    matchesSlateFilters(
      fixture,
      filters({ marketFairBands: ['70-79.9'] }),
      null
    ),
    true
  );
  assert.equal(
    matchesSlateFilters(
      makeFixture({ id: 'unpriced', markets: [] }),
      filters({ marketFairBands: ['80-89.9'] }),
      null
    ),
    false
  );
});

test('a fair band sees the full Goal ladder under the shortlist', () => {
  const fixture = makeFixture({
    id: 'f',
    markets: [makeMarket('f-1x2-h', 1.5, '1X2', 'Home Win')],
    allMarkets: [
      makeMarket('f-1x2-h', 1.5, '1X2', 'Home Win'),
      {
        ...makeMarket('f-ou-25', 1.45, 'Goals', 'Over 2.5 Goals'),
        fairProbability: 72,
      },
    ],
  });

  assert.equal(
    qualifyingMarket(fixture, 'Goals', [], ['70-79.9'])?.id,
    'f-ou-25'
  );
  assert.equal(
    qualifyingMarket(fixture, '1X2', [], ['70-79.9'])?.id,
    'f-1x2-h'
  );
  assert.equal(
    matchesSlateFilters(
      fixture,
      filters({ marketType: 'Goals', marketFairBands: ['70-79.9'] }),
      null
    ),
    true
  );
  assert.equal(countMarketFairBands([fixture])['70-79.9'], 1);
});
