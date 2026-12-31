import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseOddsBands,
  runMarketSweep,
  type MarketSweepSample,
} from './marketSweep.ts';

const sample = (
  overrides: Partial<MarketSweepSample> & {
    key: string;
    date: string;
    odds: number;
  }
): MarketSweepSample => ({
  fixtureId: 'f1',
  label: overrides.key,
  marketType: 'Goals',
  probability: 60,
  prematch: true,
  stake: 1,
  returned: 0,
  wins: 0,
  losses: 1,
  ...overrides,
});

test('parseOddsBands reads closed and open-ended ranges', () => {
  assert.deepEqual(parseOddsBands('1.2-1.5, 2.0+'), [
    { label: '1.2-1.5', min: 1.2, max: 1.5 },
    { label: '2.0+', min: 2, max: null },
  ]);
  assert.throws(() => parseOddsBands(''), /At least one odds band/);
  assert.throws(() => parseOddsBands('1.5-1.2'), /Invalid odds band/);
  assert.throws(() => parseOddsBands('short'), /Invalid odds band/);
});

test('runMarketSweep slices by band, selection, probability and split', () => {
  const samples: MarketSweepSample[] = [
    sample({
      key: 'GOALS-2H-O0.5',
      date: '2026-12-01',
      odds: 1.2,
      probability: 72,
      returned: 1.2,
      wins: 1,
      losses: 0,
    }),
    sample({
      key: 'GOALS-2H-O0.5',
      date: '2026-12-16',
      odds: 1.4,
      probability: 65,
      returned: 1.4,
      wins: 1,
      losses: 0,
    }),
    sample({
      key: 'GOALS-2H-O0.5',
      date: '2026-12-20',
      odds: 1.6,
      probability: 55,
      prematch: false,
      returned: 0,
      wins: 0,
      losses: 1,
    }),
    sample({
      key: 'GOALS-O1.5',
      date: '2026-12-10',
      odds: 1.5,
      probability: 60,
      returned: 0,
      wins: 0,
      losses: 1,
    }),
    sample({
      key: 'GOALS-O1.5',
      date: '2026-12-20',
      odds: 1.5,
      probability: 60,
      prematch: false,
      returned: 1.5,
      wins: 1,
      losses: 0,
    }),
  ];
  const oddsBands = parseOddsBands('1.2-1.5,1.5+');

  const rows = runMarketSweep(samples, {
    oddsBands,
    minPicks: 1,
    splitDate: '2026-12-16',
  });

  const top = rows[0];
  assert.equal(top.key, 'GOALS-2H-O0.5');
  assert.equal(top.oddsBand, '1.2-1.5');
  assert.equal(top.picks, 2);
  assert.equal(top.wins, 2);
  assert.equal(top.stake, 2);
  assert.equal(top.pnl, 0.6);
  assert.equal(top.roi, 30);
  assert.equal(top.hitRate, 100);
  assert.equal(top.avgOdds, 1.3);
  assert.equal(top.before?.roi, 20);
  assert.equal(top.after?.roi, 40);
  assert.equal(top.stable, true);

  // 1.5 belongs to the open-ended band, not the upper-exclusive 1.2-1.5 one.
  const over15 = rows.find((row) => row.key === 'GOALS-O1.5');
  assert.ok(over15);
  assert.equal(over15.oddsBand, '1.5+');
  assert.equal(over15.picks, 2);
  assert.equal(over15.pnl, -0.5);
  assert.equal(over15.roi, -25);
  assert.equal(over15.stable, false);

  // A slice with no samples in the band is not emitted.
  assert.equal(
    rows.some(
      (row) => row.key === 'GOALS-O1.5' && row.oddsBand === '1.2-1.5'
    ),
    false
  );
});

test('runMarketSweep applies prematch, probability and minimum-pick filters', () => {
  const samples: MarketSweepSample[] = [
    sample({
      key: 'GOALS-2H-O0.5',
      date: '2026-12-01',
      odds: 1.2,
      probability: 72,
      returned: 1.2,
      wins: 1,
      losses: 0,
    }),
    sample({
      key: 'GOALS-2H-O0.5',
      date: '2026-12-16',
      odds: 1.4,
      probability: 65,
      returned: 1.4,
      wins: 1,
      losses: 0,
    }),
    sample({
      key: 'GOALS-2H-O0.5',
      date: '2026-12-20',
      odds: 1.6,
      probability: 55,
      prematch: false,
      returned: 0,
      wins: 0,
      losses: 1,
    }),
    sample({
      key: 'GOALS-O1.5',
      date: '2026-12-20',
      odds: 1.6,
      returned: 0,
      wins: 0,
      losses: 1,
    }),
  ];

  const rows = runMarketSweep(samples, {
    oddsBands: parseOddsBands('1.2-1.5,1.5+'),
    selections: ['GOALS-2H-O0.5'],
    prematchModes: ['all', 'prematch'],
    probabilityFloors: [0, 70],
    minPicks: 1,
    splitDate: '2026-12-16',
  });

  assert.equal(
    rows.every((row) => row.key === 'GOALS-2H-O0.5'),
    true
  );
  // 1.2-1.5: all/prematch x probability 0/70 (4 rows); 1.5+: only live
  // loser, so only all x probability 0 survives.
  assert.equal(rows.length, 5);
  const filtered = rows.find(
    (row) =>
      row.oddsBand === '1.2-1.5' &&
      row.prematchMode === 'all' &&
      row.probabilityFloor === 70
  );
  assert.ok(filtered);
  assert.equal(filtered.picks, 1);
  assert.equal(filtered.roi, 20);

  const highMinimum = runMarketSweep(samples, {
    oddsBands: parseOddsBands('1.2-1.5,1.5+'),
    selections: ['GOALS-2H-O0.5'],
    prematchModes: ['all', 'prematch'],
    probabilityFloors: [0, 70],
    minPicks: 2,
    splitDate: '2026-12-16',
  });
  assert.equal(highMinimum.length, 2);
  assert.equal(
    highMinimum.every(
      (row) => row.oddsBand === '1.2-1.5' && row.probabilityFloor === 0
    ),
    true
  );
});
