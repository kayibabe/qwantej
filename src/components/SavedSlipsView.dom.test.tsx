import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { installDomTestEnv } from '../utils/domTestEnv.ts';

installDomTestEnv();

const { act, createElement: h } = await import('react');
const { createRoot } = await import('react-dom/client');
const { SavedSlipsView } = await import('./SavedSlipsView.tsx');
const { serializeTicketBackup, mergeTicketArchives } = await import(
  '../utils/ticketBackup.ts'
);
const { makeFixture, makeLeg, makeTicket } = await import('../utils/testFactories.ts');
import type { TicketMergeResult } from '../utils/ticketBackup.ts';
import type { Fixture, SavedTicket } from '../types/fixtures.ts';

type Root = ReturnType<typeof createRoot>;
let mounted: { container: HTMLElement; root: Root } | null = null;

afterEach(async () => {
  window.localStorage.removeItem('qwantej:performance-stake');
  if (!mounted) return;
  const { container, root } = mounted;
  mounted = null;
  await act(async () => root.unmount());
  container.remove();
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

async function renderView(
  options: {
    tickets?: SavedTicket[];
    fixtures?: Fixture[];
    activeSection?: string;
    onImportTickets?: (tickets: SavedTicket[]) => TicketMergeResult;
    onSyncToServer?: () => Promise<void>;
  } = {}
) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  mounted = { container, root };
  const tickets = options.tickets ?? [];
  const onImportTickets =
    options.onImportTickets ??
    ((incoming: SavedTicket[]) => mergeTicketArchives(tickets, incoming));
  const onSyncToServer = options.onSyncToServer ?? (async () => {});

  await act(async () => {
    root.render(
      h(SavedSlipsView, {
        savedTickets: tickets,
        fixtures: options.fixtures ?? [],
        fixtureSnapshots: {},
        todayDate: '2026-12-30',
        selectedDate: '2026-12-30',
        hasCurrentTicket: false,
        activeSection: options.activeSection ?? 'slips',
        storageWarning: null,
        serverSync: {
          status: 'synced',
          message: null,
          lastSyncedAt: '2026-12-30T09:00:00.000Z',
          archivedCount: 0,
        },
        onSectionChange: () => {},
        onLoadTicket: () => {},
        onDeleteTicket: () => {},
        onUpdateTicketStake: () => {},
        onImportTickets,
        onSyncToServer,
        onGoToSlate: () => {},
        onRefreshResults: async () => [],
        onLoadMatchDetails: async (dateIso: string) => ({
          dateIso,
          capturedAt: null,
          fixtures: [],
          packages: [],
        }),
      })
    );
  });
  return container;
}

async function importJson(container: HTMLElement, json: string) {
  const input = container.querySelector<HTMLInputElement>(
    'input[type="file"]'
  );
  assert.ok(input, 'expected the import file input');
  const file = new window.File([json], 'backup.json', {
    type: 'application/json',
  });
  Object.defineProperty(input, 'files', {
    configurable: true,
    value: [file],
  });
  await act(async () => {
    input.dispatchEvent(new window.Event('change', { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 10));
  });
}

test('importing a backup merges it into the archive and reports counts', async () => {
  const imported = makeTicket({
    id: 'slip-imported',
    name: 'Imported Slip',
    legs: [makeLeg('f-1', 'm-1', 2)],
  });
  const calls: SavedTicket[][] = [];
  const container = await renderView({
    onImportTickets: (tickets) => {
      calls.push(tickets);
      return { tickets, added: 1, updated: 0, skipped: 0 };
    },
  });

  await importJson(container, serializeTicketBackup([imported]));

  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].map((ticket) => ticket.id), ['slip-imported']);
  assert.match(container.textContent ?? '', /Import complete: 1 added/);
});

test('a malformed backup shows an actionable error and does not import', async () => {
  const calls: SavedTicket[][] = [];
  const container = await renderView({
    onImportTickets: (tickets) => {
      calls.push(tickets);
      return { tickets, added: 0, updated: 0, skipped: 0 };
    },
  });

  await importJson(container, '{"tickets": "not-a-list"}');

  assert.equal(calls.length, 0);
  assert.match(container.textContent ?? '', /does not contain a saved-ticket list/);
});

test('the server sync action invokes the archive sync handler', async () => {
  const pending = deferred<void>();
  let calls = 0;
  const container = await renderView({
    onSyncToServer: () => {
      calls += 1;
      return pending.promise;
    },
  });

  const button = [
    ...container.querySelectorAll<HTMLButtonElement>('button'),
  ].find((entry) => entry.textContent?.includes('Back up now'));
  assert.ok(button, 'expected a Back up now button');

  await act(async () => {
    button.click();
  });
  assert.equal(calls, 1, 'the sync handler is invoked');

  await act(async () => {
    pending.resolve();
    await pending.promise;
  });
  assert.match(container.textContent ?? '', /Server backup: 0 tickets archived/);
});

test('performance uses the manual flat stake and defaults it to 5,000', async () => {
  const fixture = makeFixture({
    id: 'f-perf',
    status: 'Finished',
    score: { home: 2, away: 0, halftimeHome: 1, halftimeAway: 0 },
    matchDateIso: '2026-11-18',
  });
  const ticket = makeTicket({
    id: 'slip-perf',
    stake: 100,
    dateIso: '2026-11-18',
    legs: [
      makeLeg('f-perf', 'f-perf-1x2-h', 2, { marketLabel: 'Home FC Win' }),
    ],
  });
  const container = await renderView({
    tickets: [ticket],
    fixtures: [fixture],
    activeSection: 'performance',
  });

  const input = container.querySelector<HTMLInputElement>(
    '#performance-stake-input'
  );
  assert.ok(input, 'expected the performance stake input');
  assert.equal(input.value, '5000');
  assert.match(container.textContent ?? '', /\+MK 5,000\.00/);

  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(
      window.HTMLInputElement.prototype,
      'value'
    )?.set;
    setter?.call(input, '2000');
    input.dispatchEvent(new window.Event('input', { bubbles: true }));
  });

  assert.match(container.textContent ?? '', /\+MK 2,000\.00/);
  assert.equal(
    window.localStorage.getItem('qwantej:performance-stake'),
    '2000'
  );
});
