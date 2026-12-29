import test from 'node:test';
import assert from 'node:assert/strict';
import type { MarketFrameworkAssessment } from '../framework/assessment.ts';
import type { Fixture, MarketOption, MarketType } from '../types/fixtures.ts';
import { makeFixture, makeMarket } from './testFactories.ts';
import { buildScoredPickRows, type ScoredPickRow } from './slateDesk.ts';
import {
  ANALYSIS_STRATEGIES,
  buildAnalysisStrategyGroups,
  qualifiesForStrategy,
  strategyTicketBlockReason,
} from './analysisStrategyTickets.ts';

function framework(
  marketId: string,
  pModel: number,
  pFair: number
): MarketFrameworkAssessment {
  return {
    marketId,
    selectionKey: 'GOALS-O2.5',
    status: 'QUALIFIED',
    reasonCodes: [],
    pModel,
    pFair,
    edge: pModel - pFair,
    relativeEdge: pModel / pFair - 1,
    ev: pModel * 1 - 1,
    evStress: pModel * 1 - 1,
    pStress: pModel,
    fairOdds: 1 / pFair,
    confidence: 'Medium',
    confidenceDowngrades: [],
    flags: [],
    marketContext: null,
    oddsAgeSeconds: 60,
    marketComplete: true,
    benchmarkBook: 'Book A',
    executionBook: 'Book A',
    value: null,
  };
}

function assessedMarket(
  id: string,
  label: string,
  odds: number,
  pFair: number,
  pModel: number,
  marketType: MarketType = 'Goals'
): MarketOption {
  const base = makeMarket(id, odds, marketType, label);
  return {
    ...base,
    fairProbability: Math.round(pFair * 1000) / 10,
    framework: framework(id, pModel, pFair),
  };
}

function scheduledFixture(
  id: string,
  homeTeam: string,
  markets: MarketOption[]
): Fixture {
  return makeFixture({
    id,
    homeTeam,
    awayTeam: `${homeTeam} Rivals`,
    status: 'Scheduled',
    statusShort: 'NS',
    awaitingResult: false,
    score: { home: null, away: null },
    markets,
    allMarkets: markets,
  });
}

function rowsFor(fixtures: Fixture[]): ScoredPickRow[] {
  return buildScoredPickRows(fixtures);
}

function byMarketId(rows: ScoredPickRow[], id: string): ScoredPickRow {
  const row = rows.find((item) => item.market.id === id);
  assert.ok(row, `expected a scored row for ${id}`);
  return row;
}

const [primary, volume] = ANALYSIS_STRATEGIES;

test('the two analysis strategies carry the exact settled-study rules without a duplicate strict card', () => {
  assert.deepEqual(
    ANALYSIS_STRATEGIES.map((strategy) => ({
      id: strategy.id,
      band: strategy.fairBandId,
      edge: strategy.minEdgePts,
    })),
    [
      { id: 'market-fair-80-89-edge-5', band: '80-89.9', edge: 5 },
      { id: 'market-fair-70-79-edge-8', band: '70-79.9', edge: 8 },
    ]
  );
});

test('qualification uses the exact fair-band and edge boundaries', () => {
  const fixtures = [
    scheduledFixture('f-80-5', 'Boundary FC', [
      assessedMarket('f-80-5-ou-25', 'Over 2.5 Goals', 1.6, 0.8, 0.85),
    ]),
    scheduledFixture('f-899-5', 'Top Band FC', [
      assessedMarket('f-899-5-ou-25', 'Over 2.5 Goals', 1.5, 0.899, 0.949),
    ]),
    scheduledFixture('f-90', 'Ninety FC', [
      assessedMarket('f-90-ou-25', 'Over 2.5 Goals', 1.5, 0.9, 0.95),
    ]),
    scheduledFixture('f-80-49', 'Short Edge FC', [
      assessedMarket('f-80-49-ou-25', 'Over 2.5 Goals', 1.6, 0.8, 0.849),
    ]),
    scheduledFixture('f-80-79', 'Almost Strict FC', [
      assessedMarket('f-80-79-ou-25', 'Over 2.5 Goals', 1.6, 0.8, 0.879),
    ]),
    scheduledFixture('f-80-8', 'Strict FC', [
      assessedMarket('f-80-8-ou-25', 'Over 2.5 Goals', 1.6, 0.8, 0.88),
    ]),
    scheduledFixture('f-70-8', 'Volume FC', [
      assessedMarket('f-70-8-ou-25', 'Over 2.5 Goals', 1.6, 0.7, 0.78),
    ]),
    scheduledFixture('f-799-8', 'Volume Top FC', [
      assessedMarket('f-799-8-ou-25', 'Over 2.5 Goals', 1.6, 0.799, 0.879),
    ]),
    scheduledFixture('f-699-8', 'Too Low FC', [
      assessedMarket('f-699-8-ou-25', 'Over 2.5 Goals', 1.6, 0.699, 0.779),
    ]),
    scheduledFixture('f-btts', 'Wrong Family FC', [
      assessedMarket('f-btts-yes', 'BTTS Yes', 1.6, 0.85, 0.91, 'BTTS'),
    ]),
    scheduledFixture('f-half', 'Half Time FC', [
      assessedMarket(
        'f-half-ou-1h',
        'Over 0.5 Goals (1st Half)',
        1.6,
        0.85,
        0.91
      ),
    ]),
  ];
  const rows = rowsFor(fixtures);

  const qualifies = (
    id: string,
    strategy = primary
  ): boolean => qualifiesForStrategy(byMarketId(rows, id), strategy);

  // Primary: 80..89.9 and edge >= 5.
  assert.equal(qualifies('f-80-5-ou-25'), true);
  assert.equal(qualifies('f-899-5-ou-25'), true);
  assert.equal(qualifies('f-90-ou-25'), false);
  assert.equal(qualifies('f-80-49-ou-25'), false);
  assert.equal(qualifies('f-80-79-ou-25'), true);
  assert.equal(qualifies('f-80-8-ou-25'), true);
  assert.equal(qualifies('f-70-8-ou-25'), false);

  // The former strict subset (same band, edge >= 8) is covered by the primary
  // rule; no separate strategy card is defined for it.
  assert.equal(ANALYSIS_STRATEGIES.length, 2);

  // Volume: 70..79.9 and edge >= 8.
  assert.equal(qualifies('f-80-8-ou-25', volume), false);
  assert.equal(qualifies('f-70-8-ou-25', volume), true);
  assert.equal(qualifies('f-799-8-ou-25', volume), true);
  assert.equal(qualifies('f-699-8-ou-25', volume), false);

  // Goals only; half-time lines are outside the settled study.
  assert.equal(qualifies('f-btts-yes'), false);
  const halfRow = byMarketId(rows, 'f-half-ou-1h');
  assert.equal(halfRow.selectionKey, 'GOALS-1H-O0.5');
  assert.equal(qualifiesForStrategy(halfRow, primary), false);

  // Hidden quarter/integer goal lines are not eligible even if handed in.
  const hiddenRow: ScoredPickRow = {
    ...byMarketId(rows, 'f-80-5-ou-25'),
    market: {
      ...makeMarket('f-80-5-ou-225', 1.6, 'Goals', 'Over 2.25 Goals'),
      fairProbability: 80,
    },
    selectionKey: 'GOALS-O2.25',
    bookProbability: 80,
    edgePts: 6,
  };
  assert.equal(qualifiesForStrategy(hiddenRow, primary), false);
  assert.equal(
    qualifiesForStrategy(
      { ...byMarketId(rows, 'f-80-5-ou-25'), bookProbability: null },
      primary
    ),
    false
  );
  assert.equal(
    qualifiesForStrategy(
      { ...byMarketId(rows, 'f-80-5-ou-25'), edgePts: null },
      primary
    ),
    false
  );
});

test('groups keep all qualifiers, block disallowed legs, and choose one per fixture', () => {
  const fixtures = [
    scheduledFixture('f-ok-1', 'Okay One', [
      assessedMarket('f-ok-1-ou-25', 'Over 2.5 Goals', 1.5, 0.85, 0.91),
    ]),
    scheduledFixture('f-ok-2', 'Okay Two', [
      assessedMarket('f-ok-2-ou-25', 'Over 2.5 Goals', 1.5, 0.85, 0.91),
    ]),
    // Two qualifying lines in one match still yield one ticket leg: the
    // stronger edge is the contribution.
    scheduledFixture('f-same', 'Same Match', [
      assessedMarket('f-same-ou-25', 'Over 2.5 Goals', 1.8, 0.85, 0.9),
      assessedMarket('f-same-ou-35', 'Over 3.5 Goals', 1.4, 0.85, 0.94),
    ]),
    scheduledFixture('f-blocked', 'Policy Blocked', [
      assessedMarket('f-blocked-ou-u55', 'Under 5.5 Goals', 1.1, 0.85, 0.91),
    ]),
    makeFixture({
      id: 'f-started',
      homeTeam: 'Started Match',
      awayTeam: 'Started Rivals',
      status: 'Finished',
      awaitingResult: false,
      markets: [
        assessedMarket('f-started-ou-25', 'Over 2.5 Goals', 1.5, 0.85, 0.91),
      ],
      allMarkets: [
        assessedMarket('f-started-ou-25', 'Over 2.5 Goals', 1.5, 0.85, 0.91),
      ],
    }),
    scheduledFixture('f-volume', 'Volume Match', [
      assessedMarket('f-volume-ou-25', 'Over 2.5 Goals', 1.6, 0.75, 0.84),
    ]),
  ];
  const rows = rowsFor(fixtures);
  const groups = buildAnalysisStrategyGroups(rows);
  assert.equal(groups.length, 2);

  const [primaryGroup, volumeGroup] = groups;
  assert.equal(primaryGroup.strategy.id, 'market-fair-80-89-edge-5');
  assert.equal(primaryGroup.rows.length, 6);
  assert.equal(primaryGroup.eligibleCount, 4);
  assert.equal(primaryGroup.blockedCount, 2);

  const blocked = primaryGroup.rows.find(
    (item) => item.row.fixtureId === 'f-blocked'
  );
  assert.ok(blocked?.ticketBlockReason);
  assert.match(blocked.ticketBlockReason, /Under 5\.5|longshot/i);
  const started = primaryGroup.rows.find(
    (item) => item.row.fixtureId === 'f-started'
  );
  assert.match(started?.ticketBlockReason ?? '', /started/i);
  assert.equal(
    strategyTicketBlockReason(byMarketId(rows, 'f-ok-1-ou-25')),
    null
  );

  assert.deepEqual(
    primaryGroup.ticketLegs.map((row) => row.fixtureId),
    ['f-same', 'f-ok-1', 'f-ok-2']
  );
  assert.equal(
    primaryGroup.ticketLegs[0].market.id,
    'f-same-ou-35',
    'one leg per fixture uses the stronger edge'
  );
  assert.equal(primaryGroup.combinedOdds, Math.round(1.4 * 1.5 * 1.5 * 100) / 100);

  assert.equal(volumeGroup.rows.length, 1);
  assert.equal(volumeGroup.rows[0].row.fixtureId, 'f-volume');
  assert.equal(volumeGroup.eligibleCount, 1);
  assert.equal(volumeGroup.blockedCount, 0);
  assert.equal(volumeGroup.combinedOdds, 1.6);
});

test('an empty slate produces two honest empty groups', () => {
  const groups = buildAnalysisStrategyGroups([]);
  for (const group of groups) {
    assert.equal(group.rows.length, 0);
    assert.equal(group.eligibleCount, 0);
    assert.equal(group.blockedCount, 0);
    assert.deepEqual(group.ticketLegs, []);
    assert.equal(group.combinedOdds, 0);
  }
});
