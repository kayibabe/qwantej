import test from 'node:test';
import assert from 'node:assert/strict';
import { makeFixture, makeMarket } from '../utils/testFactories.ts';
import { buildMatchVerdict } from './matchVerdict.ts';

const row = (overrides: Record<string, unknown> = {}) => ({
  marketId: 'm1',
  selectionKey: '1X2-H',
  label: 'Home win',
  marketType: '1X2',
  odds: 1.9,
  impliedPct: 52.6,
  pFair: 0.5,
  pModel: 0.58,
  pUsed: 0.58,
  edgePts: 8,
  ev: 0.1,
  evStress: 0.06,
  confidence: 'Medium',
  frameworkStatus: 'QUALIFIED',
  reasonCodes: [],
  bookmaker: 'Book A',
  benchmarkBook: 'Book A',
  settlement: 'Pending',
  ...overrides,
});

test('buildMatchVerdict returns act for a strong qualified pick', () => {
  const verdict = buildMatchVerdict({
    fixture: makeFixture({ id: 'f1', status: 'Scheduled' }),
    rows: [row() as any],
    picks: [row() as any],
    decisionSource: 'live',
  });
  assert.equal(verdict.action, 'act');
  assert.equal(verdict.topPick?.marketId, 'm1');
});

test('buildMatchVerdict downgrades on stale/unknown/live price flags', () => {
  const verdict = buildMatchVerdict({
    fixture: makeFixture({ id: 'f2', status: 'Scheduled', priceQuality: 'live' as any }),
    rows: [row() as any],
    picks: [row() as any],
    decisionSource: 'live',
  });
  assert.notEqual(verdict.action, 'act');
  assert.ok(verdict.flags.some((f) => f.code === 'LIVE_PRICE_CAPTURE'));
});

test('buildMatchVerdict passes when no picks/model', () => {
  const verdict = buildMatchVerdict({
    fixture: makeFixture({ id: 'f3', status: 'Scheduled', markets: [] }),
    rows: [],
    picks: [],
    decisionSource: 'none',
  });
  assert.equal(verdict.action, 'pass');
  assert.equal(verdict.topPick, null);
});
