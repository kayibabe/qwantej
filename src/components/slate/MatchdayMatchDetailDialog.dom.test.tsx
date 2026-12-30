import test from 'node:test';
import assert from 'node:assert/strict';
import type { Fixture, MarketOption } from '../../types/fixtures.ts';
import { installDomTestEnv } from '../../utils/domTestEnv.ts';
import { makeFixture, makeLeg, makeMarket } from '../../utils/testFactories.ts';

installDomTestEnv();

const { act, createElement: h } = await import('react');
const { createRoot } = await import('react-dom/client');
const { MatchdayMatchDetailDialog } = await import(
  './MatchdayMatchDetailDialog.tsx'
);

const markets = [
  makeMarket('m1', 1.8, '1X2', 'Home win'),
  makeMarket('m2', 3.2, '1X2', 'Draw'),
];

type ToggleHandler = (fixture: Fixture, market: MarketOption) => void;

function scheduledFixture() {
  return makeFixture({
    id: 'f',
    status: 'Scheduled',
    statusShort: 'NS',
    awaitingResult: false,
    score: { home: null, away: null },
    markets,
    allMarkets: markets,
  });
}

async function mount({
  fixture = scheduledFixture(),
  onToggleMarket,
  selectedLegs = [makeLeg('f', 'm1', 1.8)],
}: {
  fixture?: Fixture;
  onToggleMarket?: ToggleHandler;
  selectedLegs?: ReturnType<typeof makeLeg>[];
} = {}) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(
      h(MatchdayMatchDetailDialog, {
        fixture,
        archiveFixture: null,
        detail: null,
        isLoading: false,
        error: null,
        selectedLegs,
        onToggleMarket,
        onClose: () => {},
      })
    );
  });
  const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
  assert.ok(dialog, 'expected the match detail dialog');
  return { root, dialog };
}

test('the market board offers explicit ticket controls instead of radios', async () => {
  const calls: string[] = [];
  const { root, dialog } = await mount({
    onToggleMarket: (_fixture, market) => calls.push(market.id),
  });

  assert.equal(
    dialog.querySelectorAll('input[type="radio"]').length,
    0,
    'no radio selector'
  );
  assert.equal(dialog.querySelectorAll('select').length, 0, 'no dropdown');
  assert.equal(
    dialog.querySelectorAll('input[type="checkbox"]').length,
    0,
    'no per-market checkbox'
  );
  assert.equal(dialog.querySelectorAll('tbody tr').length, markets.length);
  assert.match(dialog.textContent ?? '', /In ticket/);

  const findButton = (label: string): HTMLButtonElement => {
    const button = [...dialog.querySelectorAll('button')].find(
      (candidate) => candidate.getAttribute('aria-label') === label
    );
    assert.ok(button, `expected button "${label}"`);
    return button as HTMLButtonElement;
  };

  await act(async () => {
    findButton('Add Draw to ticket').click();
  });
  assert.deepEqual(calls, ['m2'], 'choosing another market replaces the pick');

  await act(async () => {
    findButton('Remove Home win from ticket').click();
  });
  assert.deepEqual(calls, ['m2', 'm1']);

  await act(async () => {
    root.unmount();
  });
});

test('a read-only archive keeps the market list and no ticket selector', async () => {
  const { root, dialog } = await mount();

  assert.equal(dialog.querySelectorAll('input[type="radio"]').length, 0);
  assert.equal(dialog.querySelectorAll('tbody tr').length, markets.length);
  assert.equal(
    dialog.querySelectorAll('[aria-label^="Add "]').length,
    0,
    'no add-to-ticket buttons'
  );
  assert.equal(
    dialog.querySelectorAll('[aria-label^="Remove "]').length,
    0,
    'no remove-from-ticket buttons'
  );

  const text = dialog.textContent ?? '';
  assert.match(text, /Archived markets/);
  assert.match(
    text,
    /Read-only — this fixture is outside the current matchday\. Prices are frozen pre-kickoff quotes and cannot be added to a ticket\./
  );
  assert.match(
    text,
    /This fixture is outside the current matchday\. Prices are frozen pre-kickoff quotes and cannot be added to a ticket\./
  );
  assert.doesNotMatch(text, /Selections join the same ticket/);

  await act(async () => {
    root.unmount();
  });
});

test('a finished match is read-only even when a ticket handler is supplied', async () => {
  const finished = makeFixture({
    id: 'f',
    status: 'Finished',
    statusShort: 'FT',
    awaitingResult: false,
    markets,
    allMarkets: markets,
  });
  const { root, dialog } = await mount({
    fixture: finished,
    onToggleMarket: () => {
      assert.fail('a finished match must not call the ticket handler');
    },
  });

  assert.equal(dialog.querySelectorAll('[aria-label^="Add "]').length, 0);
  assert.equal(dialog.querySelectorAll('[aria-label^="Remove "]').length, 0);
  assert.equal(
    [...dialog.querySelectorAll('thead th')].some(
      (th) => th.textContent?.trim() === 'Ticket'
    ),
    false,
    'no ticket column on a finished match'
  );

  const text = dialog.textContent ?? '';
  assert.match(text, /FULL TIME/);
  assert.match(text, /Archived markets/);
  assert.match(text, /Read-only — this match has finished/);
  assert.match(
    text,
    /This match has finished\. Prices are frozen pre-kickoff quotes and cannot be added to a ticket\./
  );
  assert.doesNotMatch(text, /One market per match/);
  assert.doesNotMatch(text, /Selections join the same ticket/);

  await act(async () => {
    root.unmount();
  });
});

test('a live match is read-only and labels its rows as live', async () => {
  const live = makeFixture({
    id: 'f',
    status: 'Live',
    statusShort: '1H',
    awaitingResult: false,
    score: { home: 1, away: 0 },
    markets,
    allMarkets: markets,
  });
  const { root, dialog } = await mount({
    fixture: live,
    onToggleMarket: () => {
      assert.fail('a live match must not call the ticket handler');
    },
  });

  assert.equal(dialog.querySelectorAll('[aria-label^="Add "]').length, 0);
  assert.equal(dialog.querySelectorAll('[aria-label^="Remove "]').length, 0);

  const headers = [...dialog.querySelectorAll('thead th')].map((th) =>
    th.textContent?.trim()
  );
  assert.ok(headers.includes('Result'), 'live rows carry their state');
  assert.deepEqual(
    [...dialog.querySelectorAll('tbody tr')].map(
      (row) => row.lastElementChild?.textContent?.trim()
    ),
    ['Live', 'Live']
  );

  const text = dialog.textContent ?? '';
  assert.match(text, /LIVE/);
  assert.match(text, /Read-only — this match is live/);
  assert.match(text, /This match is live\. Prices are frozen pre-kickoff quotes/);

  await act(async () => {
    root.unmount();
  });
});

test('the match facts fold into one collapsible block', async () => {
  const fixture = makeFixture({
    id: 'f',
    status: 'Scheduled',
    statusShort: 'NS',
    awaitingResult: false,
    score: { home: null, away: null },
    venue: 'Test Ground',
    referee: 'A. Ref',
    round: 'Round 5',
    leagueSeason: 2026,
    markets,
    allMarkets: markets,
  });
  const { root, dialog } = await mount({ fixture });

  const details = dialog.querySelector('details');
  assert.ok(details, 'expected the collapsible match facts');
  assert.match(details.textContent ?? '', /Match facts/);
  assert.match(
    dialog.textContent ?? '',
    /Premier League · Round 5 · 16 Nov 2026, 18:00 CAT/
  );

  const facts = [...details.querySelectorAll('dt')].map((dt) => dt.textContent);
  assert.deepEqual(facts, [
    'Kickoff',
    'Venue',
    'Referee',
    'Round',
    'League',
    'Season',
  ]);

  await act(async () => {
    root.unmount();
  });
});
