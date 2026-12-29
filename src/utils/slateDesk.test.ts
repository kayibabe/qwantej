import test from 'node:test';
import assert from 'node:assert/strict';
import type { MarketFrameworkAssessment } from '../framework/assessment.ts';
import type { MarketOption, MarketType } from '../types/fixtures.ts';
import type { MarketAnalyticsRow } from '../types/analytics.ts';
import { makeFixture, makeMarket } from './testFactories.ts';
import { DEFAULT_SLATE_FILTER_STATE } from './slateFilterState.ts';
import type { SlateFilterState } from './slateFilterState.ts';
import {
  aggregateModelRecord,
  bestPickByFixture,
  buildScoredPickRows,
  filterScoredPicks,
  fixtureStateLabel,
  marketFamilyLabel,
  passesProbabilityFloor,
  rankScoredPicks,
  scoreLabel,
  scoredPickFacets,
  slateOverview,
  summariseFamilyRecords,
} from './slateDesk.ts';

/** The shared filter state with only the dimensions under test set. */
function filters(overrides: Partial<SlateFilterState> = {}): SlateFilterState {
  return { ...DEFAULT_SLATE_FILTER_STATE, ...overrides };
}

function framework(
  overrides: Partial<MarketFrameworkAssessment> = {}
): MarketFrameworkAssessment {
  return {
    marketId: 'f-1-m-1',
    selectionKey: '1X2-H',
    status: 'QUALIFIED',
    reasonCodes: [],
    pModel: 0.66,
    pFair: 0.61,
    edge: 0.05,
    relativeEdge: 0.08,
    ev: 0.1,
    evStress: 0.04,
    pStress: 0.62,
    fairOdds: 1.54,
    confidence: 'Medium',
    confidenceDowngrades: [],
    flags: [],
    marketContext: null,
    oddsAgeSeconds: 60,
    marketComplete: true,
    benchmarkBook: 'Book A',
    executionBook: 'Book A',
    value: null,
    ...overrides,
  };
}

function scoredMarket(
  id: string,
  odds: number,
  marketType: MarketType,
  frameworkOverrides: Partial<MarketFrameworkAssessment>
): MarketOption {
  return {
    ...makeMarket(id, odds, marketType, `${id} label`),
    fairProbability: 61,
    framework: framework({ marketId: id, ...frameworkOverrides }),
  };
}

function analyticsRow(
  marketType: MarketType,
  overrides: Partial<MarketAnalyticsRow> = {}
): MarketAnalyticsRow {
  return {
    key: marketType,
    label: marketType,
    marketType,
    settled: 100,
    wins: 55,
    losses: 45,
    voids: 0,
    hitRate: 55,
    stake: 100,
    returns: 104,
    netPnl: 4,
    roi: 4,
    avgOdds: 1.9,
    avgProbability: 52,
    ...overrides,
  };
}

test('market families carry the desk vocabulary', () => {
  assert.equal(marketFamilyLabel('BTTS'), 'Both Teams to Score');
  assert.equal(marketFamilyLabel('1X2'), 'Match Result');
  assert.equal(marketFamilyLabel('Goals'), 'Goals');
  assert.equal(marketFamilyLabel('Double Chance'), 'Double Chance');
});

test('assessed markets become scored picks, hidden lines never do', () => {
  const fixture = makeFixture({
    id: '1001',
    status: 'Scheduled',
    score: { home: null, away: null },
    markets: [
      scoredMarket('1001-dc-1x', 1.55, 'Double Chance', {
        edge: 0.049,
        pModel: 0.66,
        pFair: 0.611,
      }),
      scoredMarket('1001-btts-no', 2.05, 'BTTS', {
        status: 'REJECTED',
        edge: -0.02,
      }),
      scoredMarket('1001-ou-075', 1.9, 'Goals', { edge: 0.08 }),
      makeMarket('1001-ou-u35', 1.4, 'Goals', 'Under 3.5 goals'),
    ],
  });

  const rows = buildScoredPickRows([fixture]);
  assert.deepEqual(
    rows.map((row) => row.market.id),
    ['1001-dc-1x', '1001-btts-no'],
    'a hidden quarter line and an unassessed market are dropped, a negative edge is kept'
  );
  const [row, negative] = rows;
  assert.equal(row.selectionLabel, '1X (Home or Draw)');
  assert.equal(row.family, 'Double Chance');
  assert.equal(row.edgePts, 4.9);
  assert.equal(row.modelProbability, 66);
  assert.equal(row.bookProbability, 61.1);
  assert.equal(row.qualified, true);
  assert.equal(row.result, 'Pending');
  assert.equal(negative.edgePts, -2);
  assert.equal(negative.qualified, false);
});

test('scored picks are strongest first and the register keeps one per fixture', () => {
  const weak = makeFixture({
    id: 'f-weak',
    markets: [scoredMarket('f-weak-m', 1.8, 'Goals', { edge: 0.011 })],
  });
  const strong = makeFixture({
    id: 'f-strong',
    markets: [
      scoredMarket('f-strong-m1', 1.5, 'BTTS', { edge: 0.031 }),
      scoredMarket('f-strong-m2', 2.1, '1X2', { edge: 0.072 }),
    ],
  });

  const rows = buildScoredPickRows([weak, strong]);
  assert.deepEqual(
    rows.map((row) => row.market.id),
    ['f-strong-m2', 'f-strong-m1', 'f-weak-m']
  );
  const best = bestPickByFixture(rows);
  assert.equal(best.get('f-strong')?.market.id, 'f-strong-m2');
  assert.equal(best.get('f-weak')?.market.id, 'f-weak-m');
});

test('the desk ranks admitted picks above a larger raw edge', () => {
  const fixture = makeFixture({
    id: 'f-rank',
    markets: [
      scoredMarket('f-rank-held', 2.2, '1X2', {
        status: 'REJECTED',
        edge: 0.09,
      }),
      scoredMarket('f-rank-ok', 1.7, 'BTTS', { edge: 0.04 }),
    ],
  });

  const rows = buildScoredPickRows([fixture]);
  // Reverse the incoming order so the result proves the ranking, not the input.
  const ranked = rankScoredPicks([...rows].reverse());
  assert.deepEqual(
    ranked.map((row) => row.market.id),
    ['f-rank-ok', 'f-rank-held']
  );
});

test('finished fixtures settle their scored picks', () => {
  const fixture = makeFixture({
    id: '1002',
    status: 'Finished',
    score: { home: 2, away: 1 },
    markets: [
      scoredMarket('1002-1x2-h', 1.9, '1X2', { edge: 0.04 }),
      scoredMarket('1002-btts-yes', 2.0, 'BTTS', { edge: 0.03 }),
    ],
  });
  const rows = buildScoredPickRows([fixture]);
  const byMarket = new Map(rows.map((row) => [row.market.id, row]));
  assert.equal(byMarket.get('1002-1x2-h')?.result, 'Win');
  assert.equal(byMarket.get('1002-btts-yes')?.result, 'Win');
  assert.equal(scoreLabel(fixture), '2–1');
  assert.equal(fixtureStateLabel(fixture), 'Full time');
});

test('slate overview counts leagues and states once per fixture', () => {
  const fixtures = [
    makeFixture({ id: 'a', competition: 'Serie A', status: 'Finished' }),
    makeFixture({ id: 'b', competition: 'Serie A', status: 'Live' }),
    makeFixture({ id: 'c', competition: 'La Liga', status: 'Scheduled' }),
    makeFixture({ id: 'd', competition: 'La Liga', status: 'Void' }),
  ];
  assert.deepEqual(slateOverview(fixtures), {
    total: 4,
    leagues: 2,
    finished: 1,
    live: 1,
    scheduled: 1,
    voided: 1,
  });
});

test('family records rebuild hit rate and ROI from summed counts', () => {
  const records = summariseFamilyRecords([
    analyticsRow('Goals', { settled: 200, wins: 120, losses: 80, stake: 200, netPnl: -10, avgProbability: 50 }),
    analyticsRow('Goals', { settled: 50, wins: 30, losses: 20, stake: 50, netPnl: 5, avgProbability: 56 }),
    analyticsRow('BTTS', { settled: 120, wins: 60, losses: 60, stake: 120, netPnl: 12 }),
  ]);

  assert.deepEqual(
    records.map((record) => record.marketType),
    ['BTTS', 'Goals'],
    'families follow the shared display order'
  );
  const goals = records.find((record) => record.marketType === 'Goals');
  assert.ok(goals);
  assert.equal(goals.settled, 250);
  assert.equal(goals.wins, 150);
  assert.equal(goals.losses, 100);
  assert.equal(goals.hitRate, 60);
  assert.equal(goals.roi, -2);
  // (50 x 200 + 56 x 50) / 250 decided picks, then 60% hit rate minus it.
  assert.equal(goals.avgProbability, 51.2);
  assert.equal(goals.calibrationGapPts, 8.8);

  const btts = records.find((record) => record.marketType === 'BTTS');
  assert.ok(btts);
  assert.equal(btts.avgProbability, 52);
  assert.equal(btts.calibrationGapPts, -2);

  const unpriced = summariseFamilyRecords([
    analyticsRow('Goals', { avgProbability: null }),
  ]);
  assert.equal(unpriced[0].avgProbability, null);
  assert.equal(unpriced[0].calibrationGapPts, null);

  const aggregate = aggregateModelRecord(records);
  assert.equal(aggregate.settled, 370);
  assert.equal(aggregate.wins, 210);
  assert.equal(aggregate.hitRate, 56.8);
  assert.equal(aggregate.roi, 1.9);
  assert.equal(
    aggregate.bestFamily?.marketType,
    'BTTS',
    'the best family needs a meaningful sample'
  );

  const thin = aggregateModelRecord(
    summariseFamilyRecords([
      analyticsRow('BTTS', { settled: 5, stake: 5, netPnl: 50, roi: 1000 }),
    ]),
    30
  );
  assert.equal(thin.bestFamily, null, 'a five-pick family is not crowned best');
});

test('the probability floor reads the book, the model, or both', () => {
  const fixture = makeFixture({
    id: 'f-prob',
    markets: [
      scoredMarket('f-prob-1x2-h', 1.5, '1X2', {
        pModel: 0.72,
        pFair: 0.68,
        edge: 0.04,
      }),
    ],
  });
  const [row] = buildScoredPickRows([fixture]);
  assert.equal(row.modelProbability, 72);
  assert.equal(row.bookProbability, 68);

  assert.equal(passesProbabilityFloor(row, 0, 'both'), true);
  assert.equal(
    passesProbabilityFloor(row, 70, 'both'),
    false,
    'both is strict: the 68% book misses a 70% floor'
  );
  assert.equal(passesProbabilityFloor(row, 65, 'both'), true);
  assert.equal(passesProbabilityFloor(row, 70, 'model'), true);
  assert.equal(passesProbabilityFloor(row, 70, 'book'), false);

  // A missing estimate never blocks the estimate that exists...
  assert.equal(
    passesProbabilityFloor({ ...row, modelProbability: null }, 65, 'both'),
    true
  );
  // ...but a floor with nothing to read fails closed.
  assert.equal(
    passesProbabilityFloor(
      { ...row, modelProbability: null, bookProbability: null },
      65,
      'both'
    ),
    false
  );
});

test('shared slate filters narrow scored picks by family, market chip and floor', () => {
  const fixture = makeFixture({
    id: 'f-shared',
    markets: [
      scoredMarket('1001-1x2-h', 1.6, '1X2', { pModel: 0.7, pFair: 0.65 }),
      scoredMarket('1001-ou-25', 1.8, 'Goals', { pModel: 0.58, pFair: 0.54 }),
      scoredMarket('1001-btts-no', 2.0, 'BTTS', { pModel: 0.46, pFair: 0.42 }),
    ],
  });
  const rows = buildScoredPickRows([fixture]);
  const ids = (kept: ReturnType<typeof filterScoredPicks>) =>
    kept.map((row) => row.market.id).sort();

  assert.equal(filterScoredPicks(rows, filters()).length, 3);
  assert.deepEqual(ids(filterScoredPicks(rows, filters({ marketType: 'Goals' }))), [
    '1001-ou-25',
  ]);
  assert.deepEqual(
    ids(filterScoredPicks(rows, filters({ marketSelections: ['BTTS-NO'] }))),
    ['1001-btts-no']
  );
  assert.deepEqual(ids(filterScoredPicks(rows, filters({ minProbability: 55 }))), [
    '1001-1x2-h',
  ]);
  // The Goals pick clears 55 on the model (58) but not on the book (54).
  assert.deepEqual(
    ids(
      filterScoredPicks(
        rows,
        filters({ minProbability: 55, probabilityBasis: 'model' })
      )
    ),
    ['1001-1x2-h', '1001-ou-25']
  );
});

test('odds filters narrow scored picks and band facets relax their own minimum', () => {
  const fixture = makeFixture({
    id: 'f-odds',
    markets: [
      scoredMarket('odds-125', 1.25, '1X2', { pModel: 0.85, pFair: 0.8 }),
      scoredMarket('odds-160', 1.6, '1X2', { pModel: 0.7, pFair: 0.65 }),
      scoredMarket('odds-220', 2.2, '1X2', { pModel: 0.55, pFair: 0.48 }),
    ],
  });
  const rows = buildScoredPickRows([fixture]);
  const ids = (kept: ReturnType<typeof filterScoredPicks>) =>
    kept.map((row) => row.market.id).sort();

  assert.deepEqual(
    ids(filterScoredPicks(rows, filters({ minOddsInput: '1.50' }))),
    ['odds-160', 'odds-220']
  );
  assert.deepEqual(
    ids(filterScoredPicks(rows, filters({ maxOddsInput: '1.80' }))),
    ['odds-125', 'odds-160']
  );
  assert.deepEqual(
    ids(
      filterScoredPicks(
        rows,
        filters({ minOddsInput: '1.50', maxOddsInput: '1.80' })
      )
    ),
    ['odds-160']
  );

  // Each band chip is counted as if its own minimum were applied, with the
  // current minimum relaxed so the user can move between bands.
  const facets = scoredPickFacets(
    rows,
    filters({ minOddsInput: '1.50' })
  );
  assert.equal(facets.oddsBands.all, 3);
  assert.equal(facets.oddsBands['120'], 3);
  assert.equal(facets.oddsBands['130'], 2);
  assert.equal(facets.oddsBands['160'], 2);
  assert.equal(facets.oddsBands['170'], 1);
  assert.equal(facets.oddsBands['200'], 1);

  // A maximum is not relaxed: a band that only holds prices above it is empty.
  const capped = scoredPickFacets(rows, filters({ maxOddsInput: '1.80' }));
  assert.equal(capped.oddsBands.all, 2);
  assert.equal(capped.oddsBands['120'], 2);
  assert.equal(capped.oddsBands['160'], 1);
  assert.equal(capped.oddsBands['170'], 0);
});

test('Goals fair bands narrow Goals picks only and feed their facets', () => {
  const fixture = makeFixture({
    id: '1003',
    markets: [
      scoredMarket('1003-1x2-h', 1.6, '1X2', { pModel: 0.7, pFair: 0.65 }),
      scoredMarket('1003-ou-25', 1.9, 'Goals', { pModel: 0.58, pFair: 0.54 }),
      scoredMarket('1003-ou-35', 1.35, 'Goals', { pModel: 0.84, pFair: 0.81 }),
      scoredMarket('1003-btts-no', 2.0, 'BTTS', { pModel: 0.46, pFair: 0.42 }),
    ],
  });
  const rows = buildScoredPickRows([fixture]);
  const ids = (kept: ReturnType<typeof filterScoredPicks>) =>
    kept.map((row) => row.market.id).sort();

  assert.deepEqual(
    ids(filterScoredPicks(rows, filters({ marketFairBands: ['80-89.9'] }))),
    ['1003-1x2-h', '1003-btts-no', '1003-ou-35']
  );
  assert.deepEqual(
    ids(filterScoredPicks(rows, filters({ marketFairBands: ['50-59.9'] }))),
    ['1003-1x2-h', '1003-btts-no', '1003-ou-25']
  );
  assert.deepEqual(
    ids(filterScoredPicks(rows, filters({ marketFairBands: ['90-99.9'] }))),
    ['1003-1x2-h', '1003-btts-no'],
    'a band with no Goal keeps every non-Goals pick'
  );

  const facets = scoredPickFacets(
    rows,
    filters({ marketFairBands: ['80-89.9'] })
  );
  assert.equal(facets.fairBands['80-89.9'], 1);
  assert.equal(facets.fairBands['50-59.9'], 1);
  assert.equal(facets.fairBands['90-99.9'], 0);
  assert.equal(facets.fairBandsTotal, 2);
  assert.equal(facets.selectionsTotal, 3);
  assert.equal(facets.selections['GOALS-O2.5'], 0);
  assert.equal(facets.selections['GOALS-O3.5'], 1);
  assert.equal(facets.probabilities[50], 2);
  assert.equal(facets.probabilities[80], 1);
});

test('facet counts relax their own dimension but honour the others', () => {
  const fixture = makeFixture({
    id: 'f-facets',
    markets: [
      scoredMarket('1002-1x2-h', 1.6, '1X2', { pModel: 0.7, pFair: 0.65 }),
      scoredMarket('1002-ou-25', 1.8, 'Goals', { pModel: 0.58, pFair: 0.54 }),
      scoredMarket('1002-btts-no', 2.0, 'BTTS', { pModel: 0.46, pFair: 0.42 }),
    ],
  });
  const rows = buildScoredPickRows([fixture]);

  const base = scoredPickFacets(rows, filters());
  assert.equal(base.probabilities[0], 3);
  assert.equal(base.probabilities[50], 2);
  assert.equal(base.probabilities[60], 1);
  assert.equal(base.selections['1X2-H'], 1);
  assert.equal(base.selections['GOALS-O2.5'], 1);
  assert.equal(base.selections['BTTS-NO'], 1);
  assert.equal(base.selectionsTotal, 3);

  // A market chip narrows the probability counts...
  const btts = scoredPickFacets(rows, filters({ marketSelections: ['BTTS-NO'] }));
  assert.equal(btts.probabilities[40], 1);
  assert.equal(btts.probabilities[50], 0);
  // ...while the selection counts relax the chips themselves.
  assert.equal(btts.selections['1X2-H'], 1);
  assert.equal(btts.selectionsTotal, 3);
});

test('an empty analytics payload yields honest blanks', () => {
  const records = summariseFamilyRecords([]);
  assert.deepEqual(records, []);
  const aggregate = aggregateModelRecord(records);
  assert.equal(aggregate.hitRate, null);
  assert.equal(aggregate.roi, null);
  assert.equal(aggregate.bestFamily, null);
});
