import test from 'node:test';
import assert from 'node:assert/strict';
import { BTTS_SWEETSPOT_RULE } from './bttsSweetspot.ts';
import {
  MARKET_SWEETSPOT_RULES,
  isMarketSweetspotPick,
  isSweetspotBadZonePick,
  marketSweetspotRuleLabel,
  sweetspotRuleFor,
  type SweetspotMarketType,
  type SweetspotRuleRow,
} from './marketSweetspots.ts';

function row(overrides: Partial<SweetspotRuleRow> = {}): SweetspotRuleRow {
  return {
    marketType: 'Goals',
    selectionKey: 'GOALS-U2.5',
    modelProbability: 70,
    odds: 1.8,
    frameworkStatus: 'CONDITIONAL_REVIEW',
    bookProbability: 55,
    ...overrides,
  };
}

function pick(
  overrides: Partial<SweetspotRuleRow>,
  family: SweetspotMarketType
): boolean {
  return isMarketSweetspotPick(row(overrides), MARKET_SWEETSPOT_RULES[family]);
}

test('every evaluated family has a rule with coherent bounds', () => {
  const families = Object.keys(
    MARKET_SWEETSPOT_RULES
  ) as SweetspotMarketType[];
  assert.deepEqual(families.sort(), [
    '1X2',
    'BTTS',
    'Double Chance',
    'Goals',
  ]);
  for (const family of families) {
    const rule = MARKET_SWEETSPOT_RULES[family];
    assert.equal(rule.marketType, family);
    assert.ok(rule.selectionKeys.length > 0);
    assert.ok(rule.minModelProbability >= 0 && rule.minModelProbability <= 100);
    assert.ok(rule.minOdds > 1);
    assert.ok(rule.maxOdds > rule.minOdds);
    assert.ok(rule.title.length > 0);
    assert.ok(rule.evidence.length > 0);
  }
  assert.equal(MARKET_SWEETSPOT_RULES.BTTS.status, 'legacy');
  assert.equal(MARKET_SWEETSPOT_RULES.Goals.status, 'derived');
  assert.equal(MARKET_SWEETSPOT_RULES['Double Chance'].status, 'derived');
  assert.equal(MARKET_SWEETSPOT_RULES['1X2'].status, 'provisional');
});

test('the BTTS registry entry preserves the legacy baseline rule', () => {
  const rule = MARKET_SWEETSPOT_RULES.BTTS;
  assert.deepEqual(rule.selectionKeys, ['BTTS-YES']);
  assert.equal(rule.minModelProbability, BTTS_SWEETSPOT_RULE.minFairPercent);
  assert.equal(rule.minOdds, BTTS_SWEETSPOT_RULE.minOdds);
  assert.equal(rule.maxOdds, BTTS_SWEETSPOT_RULE.maxOdds);
  assert.equal(
    rule.requirePositiveDerivedEdge,
    BTTS_SWEETSPOT_RULE.requirePositiveDerivedEdge
  );
});

test('rules admit picks inside their selection, floor, odds band and edge', () => {
  assert.equal(
    pick(
      {
        marketType: 'BTTS',
        selectionKey: 'BTTS-YES',
        modelProbability: 70,
        bookProbability: 62,
        odds: 1.45,
        frameworkStatus: 'CONDITIONAL_REVIEW',
      },
      'BTTS'
    ),
    true,
    'BTTS Yes 70% at 1.45 has positive used EV and 8pp edge over fair'
  );
  assert.equal(
    pick({ modelProbability: 65, odds: 1.7 }, 'Goals'),
    true,
    'Goals Under 2.5 at the floor and minimum odds'
  );
  assert.equal(
    pick(
      { marketType: 'Double Chance', selectionKey: 'DC-X2', modelProbability: 80, odds: 1.5 },
      'Double Chance'
    ),
    true
  );
  assert.equal(
    pick(
      { marketType: '1X2', selectionKey: '1X2-A', modelProbability: 55, odds: 2 },
      '1X2'
    ),
    true
  );
});

test('rules reject the wrong family or selection key', () => {
  assert.equal(
    pick({ marketType: 'Goals', selectionKey: 'GOALS-U2.5' }, 'BTTS'),
    false
  );
  assert.equal(
    pick({ selectionKey: 'GOALS-O2.5' }, 'Goals'),
    false,
    'only Under 2.5 qualifies for Goals'
  );
  assert.equal(
    pick({ selectionKey: 'GOALS-U1.5' }, 'Goals'),
    false
  );
  assert.equal(
    pick(
      { marketType: 'Double Chance', selectionKey: 'DC-12', modelProbability: 85, odds: 1.5 },
      'Double Chance'
    ),
    false
  );
  assert.equal(
    pick(
      { marketType: '1X2', selectionKey: '1X2-H', modelProbability: 70, odds: 2 },
      '1X2'
    ),
    false,
    'Match Result rule only admits the away side'
  );
});

test('rules enforce the model floor and odds band boundaries', () => {
  assert.equal(pick({ modelProbability: 64.9, odds: 1.8 }, 'Goals'), false);
  assert.equal(pick({ modelProbability: 65, odds: 1.69 }, 'Goals'), false);
  assert.equal(pick({ modelProbability: 65, odds: 2.21 }, 'Goals'), false);
  assert.equal(pick({ modelProbability: 74.9, odds: 1.5 }, 'Double Chance'), false);
  assert.equal(
    pick(
      { marketType: 'Double Chance', selectionKey: 'DC-X2', modelProbability: 75, odds: 1.3 },
      'Double Chance'
    ),
    false,
    '75% at 1.30 has a negative derived edge'
  );
  assert.equal(
    pick(
      { marketType: 'Double Chance', selectionKey: 'DC-X2', modelProbability: 75, odds: 1.7 },
      'Double Chance'
    ),
    true
  );
  assert.equal(
    pick(
      { marketType: 'Double Chance', selectionKey: 'DC-X2', modelProbability: 75, odds: 1.71 },
      'Double Chance'
    ),
    false
  );
  assert.equal(
    pick(
      { marketType: '1X2', selectionKey: '1X2-A', modelProbability: 50, odds: 2 },
      '1X2'
    ),
    false,
    '50% at 2.00 has zero derived edge'
  );
  assert.equal(
    pick(
      { marketType: '1X2', selectionKey: '1X2-A', modelProbability: 55, odds: 2.2 },
      '1X2'
    ),
    true
  );
  assert.equal(
    pick(
      { marketType: '1X2', selectionKey: '1X2-A', modelProbability: 55, odds: 2.21 },
      '1X2'
    ),
    false
  );
  assert.equal(
    pick(
      { marketType: '1X2', selectionKey: '1X2-A', modelProbability: 49.9, odds: 2.0 },
      '1X2'
    ),
    false
  );
});

test('a missing model probability never qualifies', () => {
  assert.equal(pick({ modelProbability: null }, 'Goals'), false);
});

test('rejected or screened framework rows never qualify as sweetspots', () => {
  assert.equal(
    pick(
      { marketType: 'BTTS', selectionKey: 'BTTS-YES', modelProbability: 75, bookProbability: 62, odds: 1.45, frameworkStatus: 'REJECTED' },
      'BTTS'
    ),
    false
  );
  assert.equal(
    pick({ modelProbability: 72, odds: 1.9, frameworkStatus: 'SCREEN_ONLY' }, 'Goals'),
    false
  );
  assert.equal(
    pick(
      { marketType: '1X2', selectionKey: '1X2-A', modelProbability: 58, odds: 2.0, frameworkStatus: 'INSUFFICIENT_DATA' },
      '1X2'
    ),
    false
  );
});

test('BTTS uses calibrated/used probability for EV and edge-over-fair guardrails', () => {
  // Raw looks fine, but calibrated used probability is below book/no-EV -> block.
  assert.equal(
    pick(
      {
        marketType: 'BTTS',
        selectionKey: 'BTTS-YES',
        modelProbability: 72,
        usedProbability: 58,
        bookProbability: 64,
        odds: 1.45,
        frameworkStatus: 'CONDITIONAL_REVIEW',
      },
      'BTTS'
    ),
    false
  );
  // Calibrated used probability restores edge.
  assert.equal(
    pick(
      {
        marketType: 'BTTS',
        selectionKey: 'BTTS-YES',
        modelProbability: 72,
        usedProbability: 70,
        bookProbability: 62,
        odds: 1.45,
        frameworkStatus: 'CONDITIONAL_REVIEW',
      },
      'BTTS'
    ),
    true
  );
});

test('BTTS keeps its descriptive bad-zone clause', () => {
  const rule = MARKET_SWEETSPOT_RULES.BTTS;
  const bad = (overrides: Partial<SweetspotRuleRow>): boolean =>
    isSweetspotBadZonePick(
      row({ marketType: 'BTTS', selectionKey: 'BTTS-YES', ...overrides }),
      rule
    );

  assert.equal(bad({ modelProbability: 70, odds: 1.45 }), false);
  assert.equal(bad({ modelProbability: 70, odds: 1.7 }), true, 'odds >= 1.7');
  assert.equal(bad({ modelProbability: 54.9, odds: 1.4 }), true, 'model < 55');
  assert.equal(
    bad({ modelProbability: 56, odds: 1.6 }),
    true,
    'model 50-60 with odds 1.5-1.8'
  );
  assert.equal(bad({ modelProbability: 60, odds: 1.6 }), false);
  assert.equal(bad({ modelProbability: 56, odds: 1.49 }), false);
  assert.equal(bad({ modelProbability: null, odds: 1.4 }), false);
  assert.equal(
    bad({ modelProbability: 56, odds: 1.6, selectionKey: 'BTTS-NO' }),
    false
  );
  assert.equal(
    bad({
      modelProbability: 56,
      odds: 1.6,
      marketType: 'Goals',
      selectionKey: 'GOALS-U2.5',
    }),
    false
  );
});

test('other families have no bad-zone clause', () => {
  assert.equal(
    isSweetspotBadZonePick(row(), MARKET_SWEETSPOT_RULES.Goals),
    false
  );
});

test('rule labels spell out title, floor, odds band and guardrails', () => {
  assert.equal(
    marketSweetspotRuleLabel(MARKET_SWEETSPOT_RULES.BTTS),
    'BTTS Yes · model >= 65% · decimal odds 1.30-1.50 · used EV > 0 · edge over fair >= 5pp · not rejected'
  );
  assert.equal(
    marketSweetspotRuleLabel(MARKET_SWEETSPOT_RULES.Goals),
    'Goals Under 2.5 · model >= 65% · decimal odds 1.70-2.20 · used EV > 0 · not rejected'
  );
  assert.equal(
    marketSweetspotRuleLabel(MARKET_SWEETSPOT_RULES['Double Chance']),
    'Double Chance X2 · model >= 75% · decimal odds 1.30-1.70 · used EV > 0 · not rejected'
  );
  assert.equal(
    marketSweetspotRuleLabel(MARKET_SWEETSPOT_RULES['1X2']),
    'Match Result Away win · model >= 50% · decimal odds 1.70-2.20 · used EV > 0 · not rejected'
  );
});

test('rule lookup maps only the four evaluated families', () => {
  assert.equal(sweetspotRuleFor('Goals'), MARKET_SWEETSPOT_RULES.Goals);
  assert.equal(
    sweetspotRuleFor('Double Chance'),
    MARKET_SWEETSPOT_RULES['Double Chance']
  );
  assert.equal(sweetspotRuleFor('1X2'), MARKET_SWEETSPOT_RULES['1X2']);
  assert.equal(sweetspotRuleFor('BTTS'), MARKET_SWEETSPOT_RULES.BTTS);
  assert.equal(sweetspotRuleFor('all'), null);
  assert.equal(sweetspotRuleFor('Draw No Bet'), null);
  assert.equal(sweetspotRuleFor('not-a-market'), null);
  assert.equal(sweetspotRuleFor(null), null);
  assert.equal(sweetspotRuleFor(undefined), null);
});
