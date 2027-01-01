import test from 'node:test';
import assert from 'node:assert/strict';
import type { MarketFrameworkAssessment } from '../../src/framework/assessment.ts';
import { makeFixture, makeMarket } from '../../src/utils/testFactories.ts';
import { buildMatchDetailPackage, formRating } from './matchDetail.ts';

function framework(
  overrides: Partial<MarketFrameworkAssessment> = {}
): MarketFrameworkAssessment {
  return {
    marketId: 'f-1-1x2-h',
    selectionKey: '1X2-H',
    status: 'QUALIFIED',
    reasonCodes: [],
    pModel: 0.5,
    pFair: 0.45,
    edge: 0.05,
    relativeEdge: 0.1,
    ev: 0.1,
    evStress: 0.05,
    pStress: 0.45,
    fairOdds: 2,
    confidence: 'Medium',
    confidenceDowngrades: [],
    flags: [],
    marketContext: null,
    oddsAgeSeconds: 100,
    marketComplete: true,
    benchmarkBook: 'Book A',
    executionBook: 'Book A',
    value: null,
    ...overrides,
  };
}

function pricedMatch() {
  const home = {
    ...makeMarket('f-1-1x2-h', 2.2, '1X2', 'Home'),
    framework: framework({ marketId: 'f-1-1x2-h', selectionKey: '1X2-H' }),
  };
  const over = {
    ...makeMarket('f-1-ou-25', 2.0, 'Goals', 'Over 2.5 Goals'),
    framework: framework({
      marketId: 'f-1-ou-25',
      selectionKey: 'GOALS-O2.5',
      pModel: 0.55,
      pFair: 0.5,
    }),
  };
  const under = {
    ...makeMarket('f-1-ou-u25', 1.9, 'Goals', 'Under 2.5 Goals'),
    framework: framework({
      marketId: 'f-1-ou-u25',
      selectionKey: 'GOALS-U2.5',
      pModel: 0.45,
      pFair: 0.5,
      status: 'CONDITIONAL_REVIEW',
    }),
  };

  return makeFixture({
    id: 'f-1',
    status: 'Scheduled',
    score: { home: null, away: null },
    round: 'Regular Season - 19',
    referee: 'A. Referee',
    leagueSeason: 2026,
    modelXgHome: 1.6,
    modelXgAway: 1.0,
    markets: [home, over, under],
  });
}

test('form rating is the share of points won across the form string', () => {
  assert.equal(formRating('W-W-D-D-L'), 53);
  assert.equal(formRating('WWD'), 78);
  assert.equal(formRating('L-L-L'), 0);
  assert.equal(formRating('—'), null);
});

test('the package joins context, model, goals, odds and picks', () => {
  const pkg = buildMatchDetailPackage(pricedMatch());

  assert.equal(pkg.context.round, 'Regular Season - 19');
  assert.equal(pkg.context.referee, 'A. Referee');
  assert.equal(pkg.context.season, 2026);

  assert.ok(pkg.intelligence);
  assert.ok(Math.abs((pkg.intelligence.lambdaTotal ?? 0) - 2.6) < 1e-9);
  assert.equal(pkg.intelligence.home.rating, 87);
  assert.equal(pkg.intelligence.source, 'framework');

  assert.ok(pkg.goals);
  assert.equal(pkg.goals.rows.length, 2);
  assert.ok(pkg.goals.distribution.length > 0);
  // Over 2.5 comes before Under 2.5.
  assert.equal(pkg.goals.rows[0].selectionKey, 'GOALS-O2.5');

  assert.ok(pkg.odds);
  assert.equal(pkg.odds.rows.length, 3);

  assert.equal(pkg.picks.length, 3);
  // Qualified ranks before conditional review, then edge decides.
  assert.equal(pkg.picks[0].frameworkStatus, 'QUALIFIED');
  assert.equal(pkg.picks.at(-1)?.frameworkStatus, 'CONDITIONAL_REVIEW');

  assert.equal(pkg.referee?.name, 'A. Referee');
  assert.equal(pkg.referee?.coverage, 'referee-only');
  assert.equal(pkg.provenance.sections.referee.available, true);
  assert.equal(pkg.provenance.sections.goals.available, true);

  assert.ok(pkg.verdict);
  assert.equal(pkg.verdict.action, 'act');
  assert.equal(pkg.verdict.topPick?.marketId, pkg.picks[0].marketId);
  assert.equal(pkg.verdict.topPick?.label, pkg.picks[0].label);
  assert.match(pkg.verdict.headline, new RegExp(pkg.picks[0].label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  assert.equal(pkg.provenance.sections.verdict.available, true);
});

test('missing blocks are explicit, not zero-filled', () => {
  const pkg = buildMatchDetailPackage(
    makeFixture({
      id: 'f-2',
      formHome: '—',
      formAway: '—',
      markets: [],
    })
  );

  assert.equal(pkg.intelligence, null);
  assert.equal(pkg.goals, null);
  assert.equal(pkg.odds, null);
  assert.equal(pkg.referee, null);
  assert.deepEqual(pkg.picks, []);
  assert.equal(pkg.provenance.sections.referee.available, false);
  assert.match(
    pkg.provenance.sections.referee.reason ?? '',
    /referee/i
  );
  assert.equal(pkg.provenance.sections.picks.available, false);
  assert.equal(pkg.verdict.action, 'pass');
  assert.equal(pkg.verdict.topPick, null);
  assert.ok(pkg.verdict.risks.some((risk) => risk.code === 'NO_PRICED_MARKETS'));
});

test('a stored fair probability percent is converted to a fraction', () => {
  const market = {
    ...makeMarket('f-3-1x2-h', 2.2, '1X2', 'Home'),
    fairProbability: 45,
  };
  const pkg = buildMatchDetailPackage(
    makeFixture({ id: 'f-3', markets: [market] })
  );

  assert.equal(pkg.odds?.rows[0].pFair, 0.45);
  assert.equal(pkg.odds?.rows[0].edgePts, null);
});

test('captured referee history fills cards only above the sample floor', () => {
  const fixture = makeFixture({ id: 'f-4', referee: 'A. Ref', markets: [] });

  const withHistory = buildMatchDetailPackage(fixture, {
    refereeHistory: {
      matches: 12,
      cardsPerMatch: 4.25,
      yellowPerMatch: 3.75,
      redPerMatch: 0.5,
    },
  });
  assert.equal(withHistory.referee?.coverage, 'history');
  assert.equal(withHistory.referee?.matches, 12);
  assert.equal(withHistory.referee?.cardsPerMatch, 4.25);
  assert.equal(withHistory.referee?.expectedCards, 4.25);

  const thin = buildMatchDetailPackage(fixture, {
    refereeHistory: {
      matches: 3,
      cardsPerMatch: 6,
      yellowPerMatch: 5,
      redPerMatch: 1,
    },
  });
  assert.equal(thin.referee?.coverage, 'referee-only');
  assert.equal(thin.referee?.matches, 3);
  assert.equal(thin.referee?.cardsPerMatch, null);
  assert.match(thin.referee?.note ?? '', /3 archived/);
});
