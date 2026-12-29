import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { installDomTestEnv } from '../utils/domTestEnv.ts';
import { makeFixture, makeLeg } from '../utils/testFactories.ts';

installDomTestEnv();

const { act, createElement: h } = await import('react');
const { createRoot } = await import('react-dom/client');
const { CuratedAccaView } = await import('./CuratedAccaView.tsx');

type Root = ReturnType<typeof createRoot>;

let mounted: { container: HTMLElement; root: Root } | null = null;

const fixtures = [
  makeFixture({ id: 'f-1', status: 'Scheduled', statusShort: 'NS' }),
  makeFixture({
    id: 'f-2',
    status: 'Scheduled',
    statusShort: 'NS',
    homeTeam: 'Other FC',
  }),
];

const ticketLegs = [
  makeLeg('f-1', 'm-1', 1.8),
  makeLeg('f-2', 'm-2', 2.4, { homeTeam: 'Other FC' }),
];

async function renderView(
  legs = ticketLegs,
  isTicketSaved = false,
  slipName: string | null = null
) {
  const removed: string[] = [];
  let cleared = 0;
  let saves = 0;
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  mounted = { container, root };

  await act(async () => {
    root.render(
      h(CuratedAccaView, {
        strategyName: 'Balanced',
        strategySummary: 'Keeps the shape honest.',
        displayDate: '11 Dec 2026',
        isFetchingDate: false,
        legs,
        fixtures,
        slipName,
        minOdds: 1.5,
        stake: 1000,
        isTicketSaved,
        onGoToSlate: () => {},
        onOpenArchive: () => {},
        onSaveTicket: async () => {
          saves += 1;
          return true;
        },
        onAutoComplete: () => {},
        onRemoveLeg: (fixtureId: string) => {
          removed.push(fixtureId);
        },
        onClearAll: () => {
          cleared += 1;
        },
      })
    );
  });

  return {
    container,
    removed,
    cleared: () => cleared,
    saves: () => saves,
  };
}

function clearButton(container: HTMLElement): HTMLButtonElement {
  const button = [...container.querySelectorAll('button')].find(
    (candidate) => candidate.textContent === 'Clear Ticket'
  );
  assert.ok(button, 'expected a Clear Ticket button in the review footer');
  return button as HTMLButtonElement;
}

function saveButton(container: HTMLElement): HTMLButtonElement {
  const button = container.querySelector<HTMLButtonElement>(
    'button[aria-live="polite"]'
  );
  assert.ok(button, 'expected a Save Ticket button in the review footer');
  return button;
}

afterEach(async () => {
  if (!mounted) return;
  const { container, root } = mounted;
  await act(async () => root.unmount());
  container.remove();
  mounted = null;
});

test('every leg offers a remove control in the card and the table layout', async () => {
  const { container } = await renderView();

  const cards = [...container.querySelectorAll('article')];
  assert.equal(cards.length, ticketLegs.length);

  const rows = [...container.querySelectorAll('table tbody tr')];
  assert.equal(rows.length, ticketLegs.length);

  for (const card of cards) {
    const remove = card.querySelector('button[aria-label^="Remove "]');
    assert.ok(remove, 'each stacked card carries a remove control');
  }

  for (const row of rows) {
    const remove = row.querySelector(
      'td:last-child button[aria-label^="Remove "]'
    );
    assert.ok(remove, 'each ledger row carries a remove control');
  }

  // Both layouts name the same fixture, so the labels stay in step.
  assert.equal(
    cards[0].querySelector('button[aria-label^="Remove "]')?.getAttribute('aria-label'),
    rows[0].querySelector('td:last-child button[aria-label^="Remove "]')?.getAttribute('aria-label')
  );
});

test('removing one leg asks for that fixture only', async () => {
  const { container, removed } = await renderView();

  const remove = container
    .querySelector('article')
    ?.querySelector<HTMLButtonElement>('button[aria-label^="Remove "]');
  assert.ok(remove);

  await act(async () => {
    remove.click();
  });

  assert.deepEqual(removed, ['f-1']);
});

test('clear is disabled while the ticket is empty', async () => {
  const { container, cleared } = await renderView([]);

  assert.equal(
    container.querySelectorAll('button[aria-label^="Remove "]').length,
    0,
    'an empty ticket has nothing to remove'
  );

  const button = clearButton(container);
  assert.equal(button.disabled, true);

  await act(async () => {
    button.click();
  });
  assert.equal(cleared(), 0, 'a disabled clear never fires');
});

test('clear drops every match from a populated ticket', async () => {
  const { container, cleared } = await renderView();

  const button = clearButton(container);
  assert.equal(button.disabled, false);

  await act(async () => {
    button.click();
  });

  assert.equal(cleared(), 1);
});

test('the suggested AI Desk ticket name is shown in review', async () => {
  const slipName = 'AI Desk · BTTS · All competitions · Balanced · Score ≥80';
  const { container } = await renderView(ticketLegs, false, slipName);

  assert.match(container.textContent ?? '', new RegExp(slipName));
});

test('an unsaved ticket still offers Save', async () => {
  const { container } = await renderView();

  const button = saveButton(container);
  assert.equal(button.disabled, false);
  assert.equal(button.textContent, 'Save Ticket');
});

test('a ticket already in the archive offers no second save', async () => {
  const { container, saves } = await renderView(ticketLegs, true);

  const button = saveButton(container);
  assert.equal(button.textContent, 'Saved to Tickets');
  assert.equal(button.disabled, true);
  assert.equal(
    button.title,
    'This exact ticket is already in Saved Tickets.'
  );

  await act(async () => {
    button.click();
  });
  assert.equal(saves(), 0, 'an archived ticket is never saved twice');
});
