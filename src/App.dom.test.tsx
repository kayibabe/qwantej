import test, { afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { installDomTestEnv } from './utils/domTestEnv.ts';
import {
  PRE_REBRAND_TICKET_KEY_PREFIX,
  SAVED_TICKET_KEY_PREFIX,
  SAVED_TICKETS_LEGACY_KEY,
} from './utils/ticketArchive.ts';
import { mergeTicketArchives } from './utils/ticketBackup.ts';
import { makeFixture, makeLeg, makeMarket, makeTicket } from './utils/testFactories.ts';
import type { DailySlateResponse, Fixture, SavedTicket } from './types/fixtures.ts';
import type { PickAnalyticsResponse } from './types/analytics.ts';
import type { LedgerSummary, LedgerTicket } from './types/ledger.ts';

installDomTestEnv();

const { act, createElement: h } = await import('react');
const { createRoot } = await import('react-dom/client');
const { default: App } = await import('./App.tsx');

type Root = ReturnType<typeof createRoot>;

/**
 * A matchday the board can never be showing on its own: the app opens on
 * today, so a slip dated here is always loaded from another matchday.
 */
const OTHER_DATE = '1999-03-07';

/** A matchday whose market is below the floor and fails the framework gate. */
const REJECTED_DATE = '2000-01-02';

/** A matchday with a fully qualified market and no auto-built legs. */
const QUALIFIED_DATE = '2000-01-03';

/** A matchday used to exercise the market-priced tier presets. */
const MARKET_DATE = '2000-01-04';

/**
 * Today in the app's Central Africa Time calendar — the matchday the board
 * opens on, so a slip dated here lands in the same archive group as a slip
 * saved in this tab. Call it before rendering: the app reads the date once,
 * when it first renders, and a slip must not disagree with that.
 */
function todayIso(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Blantyre',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

/** The shadow-ledger endpoint's shape when there is nothing to report. */
const EMPTY_LEDGER_SUMMARY: LedgerSummary = {
  tickets: 0,
  won: 0,
  lost: 0,
  voided: 0,
  live: 0,
  pending: 0,
  decided: 0,
  hitRate: null,
  breakEvenHitRate: null,
  settledStake: 0,
  returns: 0,
  netPnl: 0,
  roi: null,
  avgOdds: 0,
  avgLegs: 0,
  avgFairProbability: null,
  avgClv: null,
  generatedAt: '2026-12-11T00:00:00.000Z',
  updatedAt: '2026-12-11T00:00:00.000Z',
  dateIso: null,
  availableDates: [],
  byVariant: [],
  byLegCount: [],
  byPriceQuality: [],
  recent: [],
};

/**
 * One settled shadow-ledger ticket. Two tickets sharing a fixture id are the
 * same tracked selection recorded by different strategy variants, which is the
 * repetition the dashboard digest groups.
 */
function settledLedgerTicket(
  id: string,
  fixtureId: string,
  options: {
    status?: LedgerTicket['status'];
    odds?: number;
    marketLabel?: string;
  } = {}
): LedgerTicket {
  const odds = options.odds ?? 1.3;
  const status = options.status ?? 'Lost';
  const marketId = `${fixtureId}-m`;
  return {
    id,
    dateIso: '2026-12-22',
    createdAt: '2026-12-22T18:00:00.000Z',
    kind: 'strategy',
    strategy: 'balanced',
    label: 'Balanced · 1 leg',
    targetOdds: odds,
    maxLegs: 1,
    priceQuality: 'prematch',
    legCount: 1,
    totalOdds: odds,
    fairProbability: 80,
    stake: 1,
    status,
    settledAt: '2026-12-22T20:00:00.000Z',
    settledReturn: status === 'Win' ? odds : undefined,
    legs: [
      {
        fixtureId,
        homeTeam: 'Barnet',
        awayTeam: 'Leicester',
        competition: 'FA Cup',
        kickoffTime: '18:00 CAT',
        marketId,
        marketLabel: options.marketLabel ?? 'Under 4.5 Goals',
        marketType: 'Goals',
        odds,
        impliedProbability: Math.round((100 / odds) * 10) / 10,
        rationale: 'test leg',
        priceQuality: 'prematch',
      },
    ],
  };
}

const originalFetch = globalThis.fetch;
let requests: { path: string; date?: string; marketTier?: string }[] = [];
let mounted: { container: HTMLElement; root: Root } | null = null;
/** In-memory server mirror served by the mocked `/api/tickets/archive` routes. */
let serverArchiveTickets: SavedTicket[] = [];
/** Ledger payload served by the mocked summary endpoint for the next render. */
let ledgerSummary: LedgerSummary = EMPTY_LEDGER_SUMMARY;

/** The settled featured-pick archive the dashboard reads before the ledger. */
const EMPTY_PICK_ANALYTICS: PickAnalyticsResponse = {
  strategy: 'balanced',
  generatedAt: '2026-12-23T00:00:00.000Z',
  firstDateIso: null,
  lastDateIso: null,
  sampleDates: 0,
  sampleFixtures: 0,
  marketPicks: 0,
  stakePerPick: 1,
  priceQuality: { prematch: 0, live: 0, unknown: 0 },
  featured: [],
  featuredBySelection: [],
  marketsByType: [],
  marketsBySelection: [],
  daily: [],
  featuredSelectionSamples: [],
};
let pickAnalytics: PickAnalyticsResponse = EMPTY_PICK_ANALYTICS;

function jsonResponse(data: unknown): Response {
  return {
    ok: true,
    status: 200,
    headers: {
      get: (name: string) =>
        name.toLowerCase() === 'content-type'
          ? 'application/json; charset=utf-8'
          : null,
    },
    json: async () => data,
  } as unknown as Response;
}

function boardFixture(id: string, homeTeam: string, awayTeam: string): Fixture {
  return makeFixture({
    id,
    homeTeam,
    awayTeam,
    status: 'Scheduled',
    statusShort: 'NS',
    matchDate: '11 Dec 2026',
    matchDateIso: '2026-12-11',
    kickoffTime: '18:00 CAT',
    // Far enough out that the live-result sweep never picks these up.
    kickoffTimestamp: Date.now() + 6 * 60 * 60 * 1000,
    recommendedPickId: `${id}-1x2`,
    // The live board ships de-vigged probabilities and framework decisions on
    // every priced market; without them the ticket builder admits nothing and
    // there is no saveable slip.
    markets: [
      {
        ...makeMarket(`${id}-1x2`, 1.9, '1X2', `${homeTeam} to win`),
        fairProbability: 75,
        framework: {
          marketId: `${id}-1x2`,
          selectionKey: '1X2-H',
          status: 'QUALIFIED',
          reasonCodes: [],
          pModel: 0.75,
          pFair: 0.75,
          edge: 0.05,
          relativeEdge: 0.07,
          ev: 0.1,
          evStress: 0.08,
          pStress: 0.72,
          fairOdds: 1.33,
          confidence: 'Medium',
          confidenceDowngrades: [],
          flags: [],
          marketContext: null,
          oddsAgeSeconds: 60,
          marketComplete: true,
          benchmarkBook: 'Test Feed',
          executionBook: 'Test Feed',
          value: null,
        },
      },
    ],
  });
}

function rejectedFixture(): Fixture {
  const fixture = boardFixture('f-manual', 'Manual FC', 'Rejected Rovers');
  const market = fixture.markets[0];
  return {
    ...fixture,
    matchDateIso: REJECTED_DATE,
    markets: [
      {
        ...market,
        // Below the 70% floor and rejected by the framework: manual selection
        // must still take it, since neither gate applies to a user's own pick.
        fairProbability: 40,
        framework: {
          ...market.framework!,
          status: 'REJECTED',
          reasonCodes: ['EDGE_BELOW_MIN'],
        },
      },
    ],
  };
}

function slateFor(date: string): DailySlateResponse {
  const fixtures =
    date === REJECTED_DATE
      ? [rejectedFixture()]
      : date === QUALIFIED_DATE
      ? [boardFixture('f-qualified', 'Qualified FC', 'Passing Rovers')]
      : date === OTHER_DATE
      ? [boardFixture('f-archive', 'Archive FC', 'Museum AFC')]
      : [
          boardFixture('f-alpha', 'Alpha Rovers', 'Beta Town'),
          boardFixture('f-beta', 'Gamma United', 'Delta City'),
        ];

  return {
    date,
    displayDate: date,
    timezoneLabel: 'Central Africa Time',
    dataProvider: 'Test Feed',
    strategy: 'balanced',
    minOdds: 2.8,
    strategyName: 'Balanced',
    strategySummary: 'Test strategy summary.',
    fixtures,
    recommendedLegIds:
      date === QUALIFIED_DATE
        ? []
        : fixtures.map((fixture) => ({
            fixtureId: fixture.id,
            marketId: fixture.markets[0].id,
          })),
    sources: [],
    cachedAt: `cached-${date}`,
  };
}

function marketTierFixture(id: string, team: string): Fixture {
  const fixture = boardFixture(id, team, `${team} Rivals`);
  const market = fixture.markets[0];
  return {
    ...fixture,
    markets: [
      {
        ...market,
        odds: 1.3,
        impliedProbability: 76.9,
        // Below the legacy 70% fair floor and framework-rejected: the market
        // tier builder must still keep the leg.
        fairProbability: 68,
        framework: {
          ...market.framework!,
          status: 'REJECTED',
          reasonCodes: ['EDGE_BELOW_MIN'],
        },
      },
    ],
  };
}

function marketSlateFor(
  date: string,
  tier: 'conservative' | 'balanced'
): DailySlateResponse {
  const fixtures = [
    marketTierFixture('m-one', 'Market One'),
    marketTierFixture('m-two', 'Market Two'),
    marketTierFixture('m-three', 'Market Three'),
  ];
  const combinedOdds =
    Math.round(fixtures.reduce((product, f) => product * f.markets[0].odds, 1) * 100) /
    100;
  const joint = fixtures.reduce(
    (product, f) => product * ((f.markets[0].fairProbability ?? 0) / 100),
    1
  );
  const fairChance = Math.round(joint * 1000) / 10;
  const breakEvenChance = Math.round((100 / combinedOdds) * 10) / 10;
  const expectedValue = joint * combinedOdds - 1;
  const expectedRoi = Math.round(expectedValue * 1000) / 10;
  const averageMargin =
    Math.round(
      (fixtures.reduce(
        (sum, f) =>
          sum +
          (1 - ((f.markets[0].fairProbability ?? 0) / 100) * f.markets[0].odds) *
            100,
        0
      ) /
        fixtures.length) *
        10
    ) / 10;
  const label = tier === 'conservative' ? 'Conservative' : 'Balanced';
  return {
    date,
    displayDate: date,
    timezoneLabel: 'Central Africa Time',
    dataProvider: 'Test Feed',
    strategy: 'probability',
    minOdds: tier === 'conservative' ? 2.0 : 3.0,
    strategyName: `Today's Market-Priced ${label} Acca`,
    strategySummary: 'Market-priced tier summary.',
    fixtures,
    recommendedLegIds: fixtures.map((fixture) => ({
      fixtureId: fixture.id,
      marketId: fixture.markets[0].id,
    })),
    marketTier: tier,
    marketTicket: {
      tier,
      label: `${label} · 3 legs`,
      legCount: 3,
      combinedOdds,
      fairChance,
      expectedValue,
      expectedRoi,
      averageMargin,
    },
    ticketGuard: {
      recommended: true,
      reason: `Market-priced ${label} ticket: disclosed likely-winners pick.`,
      originalLegCount: 3,
      trimmedCount: 0,
      economics: {
        legCount: 3,
        totalOdds: combinedOdds,
        fairChance,
        breakEvenChance,
        edgePts: Math.round((fairChance - breakEvenChance) * 10) / 10,
        expectedRoi,
        combinedOverround: 1,
        basis: 'fair',
      },
      marketPriced: true,
      marketTier: tier,
      marketLabel: label,
      averageMargin,
    },
    sources: [],
    cachedAt: `cached-${date}-${tier}`,
  };
}

/** The slip the tests load from the archive: its fixture is on no board. */
function loadedTicket(): SavedTicket {
  return makeTicket({
    id: 'slip-loaded',
    name: 'Cross-day Slip',
    date: '07 Mar 1999',
    dateIso: OTHER_DATE,
    stake: 1000,
    createdAt: '1999-03-07T09:00:00.000Z',
    legs: [
      makeLeg('f-loaded', 'm-loaded', 1.9, {
        homeTeam: 'Loaded FC',
        awayTeam: 'Slip United',
      }),
    ],
  });
}

function archiveKeys(): string[] {
  const keys: string[] = [];
  for (let index = 0; index < localStorage.length; index += 1) {
    const key = localStorage.key(index);
    if (key?.startsWith(SAVED_TICKET_KEY_PREFIX)) keys.push(key);
  }
  return keys;
}

function seedArchive(...tickets: SavedTicket[]): void {
  for (const ticket of tickets) {
    localStorage.setItem(
      `${SAVED_TICKET_KEY_PREFIX}${ticket.id}`,
      JSON.stringify(ticket)
    );
  }
}

function findSlipPanel(container: HTMLElement): HTMLElement | null {
  return container.querySelector('aside[aria-label="Ticket builder"]');
}

function ticketPanel(container: HTMLElement): HTMLElement {
  const panel = findSlipPanel(container);
  assert.ok(panel, 'expected the accumulator slip panel');
  return panel;
}

function buttonIn(root: HTMLElement, text: string): HTMLButtonElement | null {
  return (
    [...root.querySelectorAll('button')].find(
      (button) => button.textContent?.trim() === text
    ) ?? null
  );
}

function navButton(container: HTMLElement, label: string): HTMLButtonElement | null {
  return (
    [...container.querySelectorAll('button')].find((button) =>
      button.textContent?.trim().startsWith(label)
    ) ?? null
  );
}

function requireButton(root: HTMLElement, text: string): HTMLButtonElement {
  const button = buttonIn(root, text);
  assert.ok(button, `expected a "${text}" button`);
  return button;
}

/**
 * A slip card is on screen when its action group is: scoped to the card, so
 * an incidental mention of the name elsewhere cannot satisfy the assertion.
 */
function ticketCard(container: HTMLElement, name: string): HTMLElement | null {
  return container.querySelector(`[aria-label="Actions for ${name}"]`);
}

async function click(button: HTMLButtonElement): Promise<void> {
  await act(async () => {
    button.click();
  });
}

/** Set a controlled input through the prototype so React sees the change. */
async function typeInto(input: HTMLInputElement, value: string): Promise<void> {
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(
      window.HTMLInputElement.prototype,
      'value'
    )?.set;
    setter?.call(input, value);
    input.dispatchEvent(new window.Event('input', { bubbles: true }));
  });
}

async function waitFor(predicate: () => boolean, label: string): Promise<void> {
  // Generous deadline: the first wait after navigating to a new tab is for a
  // lazily imported view (and its children) to compile and mount, which on a
  // cold, CPU-contended runner is far slower than a state update.
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
  }
  throw new Error(`Timed out waiting for ${label}`);
}

/**
 * Market tiles sit behind the collapsed "Markets" section on each fixture
 * card. Expand every card before querying a tile.
 */
async function expandMarkets(container: HTMLElement): Promise<void> {
  await waitFor(
    () => container.querySelector('button[aria-controls^="markets-"]') !== null,
    'a markets section'
  );
  for (const toggle of [
    ...container.querySelectorAll<HTMLButtonElement>(
      'button[aria-controls^="markets-"]'
    ),
  ]) {
    if (toggle.getAttribute('aria-expanded') !== 'true') await click(toggle);
  }
}

/** The rich card board now lives behind Fixtures → Card board. */
async function openCardBoard(container: HTMLElement): Promise<void> {
  await waitFor(() => buttonIn(container, 'Fixtures') !== null, 'the Fixtures tab');
  await click(requireButton(container, 'Fixtures'));
  await waitFor(
    () => buttonIn(container, 'Card board') !== null,
    'the card board toggle'
  );
  await click(requireButton(container, 'Card board'));
  await waitFor(
    () => container.querySelector('button[aria-controls^="markets-"]') !== null,
    'the card board'
  );
}

async function openAccumulatorTicket(container: HTMLElement): Promise<void> {
  await waitFor(
    () =>
      findSlipPanel(container) !== null ||
      buttonIn(container, 'Ticket') !== null,
    'the ticket tab'
  );
  if (!findSlipPanel(container)) {
    const slateNav = container.querySelector('nav[aria-label="Slate pages"]');
    assert.ok(slateNav, 'expected the Slate page tabs');
    const ticketTab = [...slateNav.querySelectorAll('button')].find(
      (button) => button.textContent?.trim() === 'Ticket'
    );
    assert.ok(ticketTab, 'expected the Slate Ticket tab');
    await click(ticketTab as HTMLButtonElement);
  }
  await waitFor(() => findSlipPanel(container) !== null, 'the ticket page');
  // DEBUG
}

/** The settled picks digest and record now live in Analytics → Settled. */
async function openSettledAnalytics(container: HTMLElement): Promise<void> {
  await waitFor(
    () => navButton(container, 'Analytics') !== null,
    'the Analytics navigation item'
  );
  await click(navButton(container, 'Analytics')!);
  await waitFor(
    () => container.querySelector('nav[aria-label="Analytics pages"]') !== null,
    'the Analytics section tabs'
  );
  const nav = container.querySelector('nav[aria-label="Analytics pages"]')!;
  const settled = [...nav.querySelectorAll('button')].find(
    (button) => button.textContent?.trim() === 'Settled'
  );
  assert.ok(settled, 'expected a Settled analytics section');
  await click(settled as HTMLButtonElement);
  await waitFor(
    () =>
      container.querySelector(
        'section[aria-label="Settled picks and record"]'
      ) !== null,
    'the settled picks section'
  );
}

/** The slate has landed and built a ticket that is actually saveable. */
async function waitForSaveReady(container: HTMLElement): Promise<void> {
  await openAccumulatorTicket(container);
  await waitFor(() => {
    const button = buttonIn(container, 'Save Ticket');
    return button !== null && !button.disabled;
  }, 'an enabled Save Ticket');
}

/**
 * The slip reports the archive already holds this ticket. The builder calls it
 * "Saved", the Ticket Review calls it "Saved to Tickets".
 */
async function waitForSaved(container: HTMLElement): Promise<void> {
  await waitFor(() => {
    const panel = findSlipPanel(container);
    if (!panel) return false;
    return [...panel.querySelectorAll('button')].some(
      (button) =>
        button.disabled &&
        (button.textContent === 'Saved' || button.textContent === 'Saved to Tickets')
    );
  }, 'the save confirmation');
}

async function renderApp(): Promise<HTMLElement> {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  mounted = { container, root };
  await act(async () => {
    root.render(h(App));
  });
  return container;
}

async function unmountApp(): Promise<void> {
  if (!mounted) return;
  const { container, root } = mounted;
  mounted = null;
  await act(async () => root.unmount());
  container.remove();
}

/** Drives the whole load-a-slip flow, including its replace confirmation. */
async function loadIntoBuilder(container: HTMLElement): Promise<void> {
  const load = navButton(container, 'Load into Builder');
  assert.ok(load, 'expected a Load into Builder button');
  await click(load);

  // The builder holds a ticket, so loading always asks to replace it first.
  await waitFor(
    () => buttonIn(container, 'Replace ticket') !== null,
    'the replace confirmation'
  );
  await click(requireButton(container, 'Replace ticket'));
}

beforeEach(() => {
  localStorage.clear();
  // Earlier tests navigate by rewriting the URL; each test starts at the root.
  window.history.replaceState({}, '', '/');
  requests = [];
  serverArchiveTickets = [];
  ledgerSummary = EMPTY_LEDGER_SUMMARY;
  pickAnalytics = EMPTY_PICK_ANALYTICS;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    let date: string | undefined;
    let marketTier: string | undefined;
    if (init?.body) {
      try {
        const body = JSON.parse(String(init.body)) as {
          date?: string;
          marketTier?: string;
        };
        date = body.date;
        marketTier = body.marketTier;
      } catch {
        date = undefined;
      }
    }
    requests.push({ path, date, marketTier });

    if (path.includes('/api/fixtures/today')) {
      if (marketTier === 'conservative' || marketTier === 'balanced') {
        return jsonResponse(marketSlateFor(date ?? 'unknown', marketTier));
      }
      return jsonResponse(slateFor(date ?? 'unknown'));
    }
    if (path.includes('/api/fixtures/pick-records')) {
      return jsonResponse({
        strategy: 'balanced',
        sampleDates: 0,
        sampleFixtures: 0,
        records: [],
        generatedAt: '2026-12-11T00:00:00.000Z',
      });
    }
    if (path.includes('/api/analytics/picks')) {
      return jsonResponse(pickAnalytics);
    }
    if (path.includes('/api/ledger/summary')) {
      return jsonResponse(ledgerSummary);
    }
    if (path.includes('/api/tickets/archive')) {
      if (init?.method === 'PUT') {
        const body = JSON.parse(String(init.body)) as {
          tickets?: SavedTicket[];
        };
        const merged = mergeTicketArchives(
          serverArchiveTickets,
          body.tickets ?? []
        );
        serverArchiveTickets = merged.tickets;
        return jsonResponse({
          tickets: serverArchiveTickets,
          updatedAt: '2026-12-30T09:00:00.000Z',
          added: merged.added,
          updated: merged.updated,
          skipped: merged.skipped,
        });
      }
      if (init?.method === 'DELETE') {
        const id = decodeURIComponent(
          path.split('/api/tickets/archive/')[1] ?? ''
        );
        const before = serverArchiveTickets.length;
        serverArchiveTickets = serverArchiveTickets.filter(
          (ticket) => ticket.id !== id
        );
        return jsonResponse({
          tickets: serverArchiveTickets,
          updatedAt: '2026-12-30T09:00:00.000Z',
          deleted: before !== serverArchiveTickets.length,
        });
      }
      return jsonResponse({
        tickets: serverArchiveTickets,
        updatedAt: serverArchiveTickets.length
          ? '2026-12-30T09:00:00.000Z'
          : null,
      });
    }
    return jsonResponse({ fixtures: [] });
  }) as typeof fetch;
});

afterEach(async () => {
  if (mounted) {
    const { container, root } = mounted;
    mounted = null;
    await act(async () => root.unmount());
    container.remove();
  }
  // Restored last: an unmount must not be able to reach the real network.
  globalThis.fetch = originalFetch;
});

test('the desk has Fixtures, Picks and Ticket tabs; the ticket keeps its own tab', async () => {
  const container = await renderApp();
  await waitFor(
    () => container.querySelector('nav[aria-label="Slate pages"]') !== null,
    'the Slate page tabs'
  );

  const nav = () => container.querySelector('nav[aria-label="Slate pages"]')!;
  const tabs = () =>
    [...nav().querySelectorAll('button')].map((button) =>
      button.textContent?.trim()
    );
  assert.deepEqual(tabs(), ['Fixtures', 'Picks', 'Ticket']);

  // The desk opens on Fixtures (the card board by default) and the old
  // dashboard counts folded into the compact Matchday summary strip.
  await waitFor(
    () => container.querySelector('section[aria-label="Fixture register"]') !== null,
    'the fixture register'
  );
  assert.ok(container.querySelector('section[aria-label="Matchday summary"]'));
  assert.equal(
    container.querySelector('section[aria-label="Matchday dashboard"]'),
    null,
    'the removed dashboard tab no longer renders'
  );
  assert.match(
    container.querySelector('section[aria-label="Fixture register"]')?.textContent ?? '',
    /Alpha Rovers/
  );
  assert.equal(findSlipPanel(container), null);

  // Picks holds the pick list, shortlist and strategy tickets as views.
  await click(requireButton(container, 'Picks'));
  await waitFor(
    () => container.querySelector('section[aria-label="Picks to review"]') !== null,
    'the Picks page'
  );
  await click(requireButton(container, 'Strategy tickets'));
  await waitFor(
    () => container.querySelector('[data-analysis-strategy-tickets]') !== null,
    'the strategy tickets view'
  );
  assert.match(
    container.querySelector('[data-analysis-strategy-tickets]')?.textContent ?? '',
    /Market scope: All markets/
  );

  const slateNav = container.querySelector('nav[aria-label="Slate pages"]')!;
  const ticketTab = [...slateNav.querySelectorAll('button')].find(
    (button) => button.textContent?.trim() === 'Ticket'
  )!;
  await click(ticketTab);
  await waitFor(() => findSlipPanel(container) !== null, 'the ticket page');
  assert.equal(
    container.querySelector('section[aria-label="Picks to review"]'),
    null,
    'the ticket replaces the desk pages instead of consuming their sidebar'
  );
  const ticketPage = container.querySelector<HTMLElement>(
    'section[aria-label="Ticket page"]'
  );
  assert.ok(ticketPage);
  assert.deepEqual(tabs(), ['Fixtures', 'Picks', 'Ticket']);
  assert.equal(findSlipPanel(container) !== null, true);
  assert.equal(
    container.querySelector('section[aria-label="Matchday summary"]'),
    null,
    'the summary strip stays out of the way on the focused Ticket tab'
  );
});

test('the strategy Review ticket action opens the desk Ticket tab', async () => {
  const container = await renderApp();
  await waitFor(
    () => container.querySelector('nav[aria-label="Slate pages"]') !== null,
    'the Slate page tabs'
  );
  const nav = () => container.querySelector('nav[aria-label="Slate pages"]')!;
  const tab = (label: string) =>
    [...nav().querySelectorAll('button')].find(
      (button) => button.textContent?.trim() === label
    );

  await click(tab('Picks') as HTMLButtonElement);
  await waitFor(
    () => container.querySelector('section[aria-label="Picks to review"]') !== null,
    'the Picks page'
  );
  const strategyButton = [...container.querySelectorAll('button')].find(
    (button) => button.textContent?.trim() === 'Strategy tickets'
  );
  assert.ok(strategyButton, 'expected the Strategy tickets view switch');
  await click(strategyButton as HTMLButtonElement);
  await waitFor(
    () => container.querySelector('[data-analysis-strategy-tickets]') !== null,
    'the strategy tickets view'
  );

  const review = [...container.querySelectorAll('button')].find((button) =>
    button.textContent?.replace(/\s+/g, ' ').trim().startsWith('Review ticket')
  );
  assert.ok(review, 'expected a Review ticket action on a strategy card');
  await click(review as HTMLButtonElement);

  await waitFor(
    () => container.querySelector('section[aria-label="Ticket page"]') !== null,
    'the desk Ticket page'
  );
  assert.ok(findSlipPanel(container), 'expected the ticket builder');
  assert.equal(tab('Ticket')?.getAttribute('aria-current'), 'page');
  assert.equal(
    container.querySelector('section[aria-label="Picks to review"]'),
    null,
    'the desk leaves Picks for the Ticket tab'
  );
});

test('legacy slate section links land on their consolidated desk tabs', async () => {
  const cases: ReadonlyArray<[string, string, string]> = [
    ['dashboard', 'Fixtures', 'section[aria-label="Fixture register"]'],
    ['board', 'Fixtures', 'section[aria-label="Fixture register"]'],
    ['pick-shortlist', 'Picks', 'section[aria-label="Picks to review"]'],
    ['analysis-strategy', 'Picks', 'section[aria-label="Picks to review"]'],
    ['accumulator-ticket', 'Ticket', 'section[aria-label="Ticket page"]'],
  ];

  for (const [section, expectedTab, readySelector] of cases) {
    await unmountApp();
    window.history.replaceState(
      {},
      '',
      `/?tab=slate&section=${section}`
    );
    const container = await renderApp();
    await waitFor(
      () => container.querySelector(readySelector) !== null,
      `the ${section} landing page`
    );
    const nav = container.querySelector('nav[aria-label="Slate pages"]');
    assert.ok(nav, `expected the Slate page tabs for ${section}`);
    const active = [...nav.querySelectorAll('button')].find(
      (button) => button.getAttribute('aria-current') === 'page'
    );
    assert.equal(
      active?.textContent?.trim(),
      expectedTab,
      `${section} lands on the ${expectedTab} tab`
    );
  }
});

test('clicking a fixture opens its full match detail', async () => {
  const container = await renderApp();
  await waitFor(
    () => buttonIn(container, 'Register') !== null,
    'the register toggle'
  );
  await click(requireButton(container, 'Register'));
  await waitFor(
    () => buttonIn(container, 'Alpha Rovers v Beta Town') !== null,
    'the register rows'
  );

  await click(requireButton(container, 'Alpha Rovers v Beta Town'));
  // The dialog portals to document.body, outside the app container.
  await waitFor(
    () => document.querySelector('[role="dialog"]') !== null,
    'the match detail dialog'
  );

  const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
  assert.ok(dialog, 'expected the match detail dialog');
  assert.equal(dialog.getAttribute('aria-modal'), 'true');
  assert.match(dialog.textContent ?? '', /Alpha Rovers vs Beta Town/);
  assert.match(dialog.textContent ?? '', /Markets on the slate/);
  assert.match(
    dialog.textContent ?? '',
    /Alpha Rovers to win/,
    'the slate prices stay available when no package is archived'
  );

  await click(requireButton(dialog, 'Close'));
  await waitFor(
    () => document.querySelector('[role="dialog"]') === null,
    'the dialog to close'
  );
});

test('register and card board share one fixture search and filter count', async () => {
  const container = await renderApp();
  await waitFor(
    () => buttonIn(container, 'Register') !== null,
    'the register toggle'
  );
  await click(requireButton(container, 'Register'));
  await waitFor(
    () => container.querySelector('input[aria-label="Search fixtures"]') !== null,
    'the register search'
  );

  const registerSearch = container.querySelector<HTMLInputElement>(
    'input[aria-label="Search fixtures"]'
  )!;
  await typeInto(registerSearch, 'Alpha');
  const registerText = container.textContent ?? '';
  assert.match(registerText, /Alpha Rovers/);
  assert.doesNotMatch(registerText, /Gamma United/);
  assert.match(registerText, /1 shared slate filter active/);

  await click(requireButton(container, 'Card board'));
  await waitFor(
    () =>
      container.querySelector('input[aria-label="Search this matchday"]') !==
      null,
    'the board search'
  );
  const boardSearch = container.querySelector<HTMLInputElement>(
    'input[aria-label="Search this matchday"]'
  )!;
  assert.equal(
    boardSearch.value,
    'Alpha',
    'the board picks up the search typed on the register'
  );
  assert.match(container.textContent ?? '', /Search: Alpha/);
  assert.match(container.textContent ?? '', /Alpha Rovers/);
  assert.doesNotMatch(container.textContent ?? '', /Gamma United/);

  await click(requireButton(container, 'Register'));
  await waitFor(
    () => container.querySelector('input[aria-label="Search fixtures"]') !== null,
    'the register search again'
  );
  assert.equal(
    container.querySelector<HTMLInputElement>(
      'input[aria-label="Search fixtures"]'
    )!.value,
    'Alpha',
    'the register keeps the search typed on the board'
  );
  await click(requireButton(container, 'Clear'));
  await waitFor(
    () =>
      container.querySelector<HTMLInputElement>(
        'input[aria-label="Search fixtures"]'
      )?.value === '',
    'the cleared search'
  );
  assert.match(container.textContent ?? '', /Gamma United/);
});

test('the card board fixture opens the same match detail', async () => {
  const container = await renderApp();
  await openCardBoard(container);

  const opener = container.querySelector<HTMLButtonElement>(
    'button[aria-label="Open match detail for Alpha Rovers v Beta Town"]'
  );
  assert.ok(opener, 'expected the board fixture title to be clickable');
  await click(opener);

  await waitFor(
    () => document.querySelector('[role="dialog"]') !== null,
    'the match detail dialog'
  );
  const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
  assert.ok(dialog, 'expected the match detail dialog');
  assert.match(dialog.textContent ?? '', /Alpha Rovers vs Beta Town/);
  assert.match(dialog.textContent ?? '', /Markets on the slate/);

  await click(requireButton(dialog, 'Close'));
  await waitFor(
    () => document.querySelector('[role="dialog"]') === null,
    'the dialog to close'
  );
});

test('a shape the pool cannot reach disables Boost and says why', async () => {
  const container = await renderApp();
  await waitForSaveReady(container);
  const panel = ticketPanel(container);

  const valueShape = [...panel.querySelectorAll('button')].find(
    (button) => button.textContent?.trim() === 'Value · 10.00+ (lottery)'
  );
  assert.ok(valueShape, 'expected the Value shape chip');
  await click(valueShape);

  await waitFor(
    () =>
      [...panel.querySelectorAll('button')].some(
        (button) =>
          button.textContent?.includes('Boost to 10.00+') && button.disabled
      ),
    'a disabled Boost'
  );
  assert.match(panel.textContent ?? '', /qualified pool is exhausted/i);
});

test('a research boost is labelled and reports when even it runs out', async () => {
  const container = await renderApp();
  await waitForSaveReady(container);
  const panel = ticketPanel(container);

  const valueShape = [...panel.querySelectorAll('button')].find(
    (button) => button.textContent?.trim() === 'Value · 10.00+ (lottery)'
  );
  assert.ok(valueShape, 'expected the Value shape chip');
  await click(valueShape);

  await waitFor(
    () =>
      [...panel.querySelectorAll('button')].some(
        (button) =>
          button.textContent?.includes('Boost to 10.00+') && button.disabled
      ),
    'a disabled Boost'
  );

  const research = [...panel.querySelectorAll('button')].find(
    (button) => button.textContent?.trim() === 'Research boost'
  );
  assert.ok(research, 'expected the explicitly labelled research override');
  await click(research);

  await waitFor(
    () =>
      (panel.textContent ?? '').includes(
        'No further markets can be added automatically'
      ),
    'the research shortfall note'
  );
});

test('a ticket leg opens its match detail', async () => {
  const container = await renderApp();
  await waitForSaveReady(container);

  const panel = ticketPanel(container);
  const opener = panel.querySelector<HTMLButtonElement>(
    'button[aria-label="Open match detail for Alpha Rovers vs Beta Town"]'
  );
  assert.ok(opener, 'expected the ticket fixture title to be clickable');
  await click(opener);

  await waitFor(
    () => document.querySelector('[role="dialog"]') !== null,
    'the match detail dialog'
  );
  const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
  assert.ok(dialog, 'expected the match detail dialog');
  assert.match(dialog.textContent ?? '', /Alpha Rovers vs Beta Town/);

  await click(requireButton(dialog, 'Close'));
  await waitFor(
    () => document.querySelector('[role="dialog"]') === null,
    'the dialog to close'
  );
});

test('a slip saved here never overwrites a slip another tab saved', async () => {
  // Captured before render: the board fixes its matchday when it first renders.
  const today = todayIso();
  const container = await renderApp();

  await waitForSaveReady(container);

  // 1. This tab saves its first slip: one key, no legacy array slot.
  await click(requireButton(container, 'Save Ticket'));
  await waitForSaved(container);
  assert.equal(archiveKeys().length, 1);
  assert.equal(localStorage.getItem(SAVED_TICKETS_LEGACY_KEY), null);

  // 2. Another tab saves a slip of its own; its write arrives as an event.
  const other = makeTicket({
    id: 'slip-other',
    name: 'Other Tab Slip',
    date: today,
    dateIso: today,
    createdAt: new Date().toISOString(),
    legs: [
      makeLeg('f-other', 'm-other', 2.1, {
        homeTeam: 'Other FC',
        awayTeam: 'Remote United',
      }),
    ],
  });
  const otherKey = `${SAVED_TICKET_KEY_PREFIX}slip-other`;
  localStorage.setItem(otherKey, JSON.stringify(other));
  await act(async () => {
    window.dispatchEvent(
      new window.StorageEvent('storage', {
        key: otherKey,
        newValue: JSON.stringify(other),
      })
    );
  });

  // The side-menu badge counts what this tab holds: one saved here, one adopted.
  assert.equal(
    navButton(container, 'Saved Tickets')?.textContent,
    'Saved Tickets2',
    "the other tab's slip is adopted without a reload"
  );

  // 3. Both slips are listed.
  const menu = navButton(container, 'Saved Tickets');
  assert.ok(menu, 'expected the Saved Tickets menu item');
  await click(menu);
  await waitFor(
    () => ticketCard(container, 'Other Tab Slip') !== null,
    "the other tab's slip in the archive"
  );

  // 4. Change this tab's ticket and save again — the other tab's slip must
  //    still be on disk afterwards, which a whole-archive write would lose.
  const slateMenu = navButton(container, 'Matchday Slate');
  assert.ok(slateMenu, 'expected the Matchday Slate menu item');
  await click(slateMenu);
  await openAccumulatorTicket(container);

  const panel = ticketPanel(container);
  const remove = panel.querySelector<HTMLButtonElement>(
    'button[aria-label^="Remove "]'
  );
  assert.ok(remove, 'expected a per-leg remove button on the slip');
  await click(remove);
  await waitForSaveReady(container);
  await click(requireButton(container, 'Save Ticket'));
  await waitForSaved(container);

  const survivor = localStorage.getItem(otherKey);
  assert.ok(survivor, "the other tab's slip survives this tab's write");
  assert.equal(
    (JSON.parse(survivor) as SavedTicket).id,
    'slip-other',
    "and arrives with its content intact, not rewritten"
  );
  assert.equal(
    archiveKeys().length,
    3,
    "both of this tab's slips and the other tab's slip are kept"
  );
});

test('the Ticket Review tab counts working legs until the ticket is saved', async () => {
  const container = await renderApp();
  await waitForSaveReady(container);

  const tabText = () =>
    navButton(container, 'Ticket Review')?.textContent?.trim() ?? '';
  assert.match(tabText(), /^Ticket Review[1-9]\d*$/);

  await click(requireButton(container, 'Save Ticket'));
  await waitForSaved(container);

  assert.equal(tabText(), 'Ticket Review');
});

test('a saved slip stake is editable and persists', async () => {
  const container = await renderApp();
  await waitForSaveReady(container);
  await click(requireButton(container, 'Save Ticket'));
  await waitForSaved(container);

  const savedMenu = navButton(container, 'Saved Tickets');
  assert.ok(savedMenu, 'expected the Saved Tickets menu item');
  await click(savedMenu);

  let edit: HTMLButtonElement | null = null;
  await waitFor(() => {
    edit = container.querySelector<HTMLButtonElement>(
      'button[aria-label^="Edit stake for"]'
    );
    return edit !== null;
  }, 'the editable stake');
  await click(edit as unknown as HTMLButtonElement);

  const input = container.querySelector<HTMLInputElement>(
    'input[aria-label^="Stake for"]'
  );
  assert.ok(input, 'expected the stake input');
  const setter = Object.getOwnPropertyDescriptor(
    window.HTMLInputElement.prototype,
    'value'
  )?.set;
  await act(async () => {
    setter?.call(input, '5');
    input.dispatchEvent(new window.Event('input', { bubbles: true }));
  });

  const save = container.querySelector<HTMLButtonElement>(
    'button[aria-label="Save stake"]'
  );
  assert.ok(save, 'expected the stake save button');
  await click(save);

  await waitFor(
    () => (container.textContent ?? '').includes('MK 5.00'),
    'the updated stake'
  );
  const keys = archiveKeys();
  assert.equal(keys.length, 1);
  const stored = JSON.parse(localStorage.getItem(keys[0]) ?? '{}') as SavedTicket;
  assert.equal(stored.stake, 5);
});

test('a slip another tab deletes is removed from this tab too', async () => {
  // Captured before render: the board fixes its matchday when it first renders.
  const today = todayIso();
  const container = await renderApp();
  await waitForSaveReady(container);
  assert.equal(navButton(container, 'Saved Tickets')?.textContent, 'Saved Tickets');

  const other = makeTicket({
    id: 'slip-shortlived',
    name: 'Short-lived Slip',
    date: today,
    dateIso: today,
    createdAt: new Date().toISOString(),
    legs: [
      makeLeg('f-short', 'm-short', 1.7, {
        homeTeam: 'Brief FC',
        awayTeam: 'Gone United',
      }),
    ],
  });
  const otherKey = `${SAVED_TICKET_KEY_PREFIX}slip-shortlived`;
  localStorage.setItem(otherKey, JSON.stringify(other));

  await act(async () => {
    window.dispatchEvent(
      new window.StorageEvent('storage', {
        key: otherKey,
        newValue: JSON.stringify(other),
      })
    );
  });
  assert.equal(
    navButton(container, 'Saved Tickets')?.textContent,
    'Saved Tickets1',
    "the other tab's slip is adopted"
  );

  // The other tab then deletes it: this tab must follow, key included.
  await act(async () => {
    window.dispatchEvent(
      new window.StorageEvent('storage', { key: otherKey, newValue: null })
    );
  });
  await waitFor(
    () => navButton(container, 'Saved Tickets')?.textContent === 'Saved Tickets',
    "the other tab's deletion to be applied"
  );
  assert.equal(
    localStorage.getItem(otherKey),
    null,
    'the key is removed from disk as well'
  );
});

test('deleting a slip removes only its own key from the archive', async () => {
  const doomed = makeTicket({
    id: 'slip-doomed',
    name: 'Doomed Slip',
    date: '07 Mar 1999',
    dateIso: OTHER_DATE,
    createdAt: '1999-03-07T11:00:00.000Z',
    legs: [
      makeLeg('f-doomed', 'm-doomed', 1.5, {
        homeTeam: 'Doomed FC',
        awayTeam: 'Saved United',
      }),
    ],
  });
  const kept = makeTicket({
    id: 'slip-kept',
    name: 'Kept Slip',
    // Same matchday as the doomed slip: the archive opens one day at a time,
    // so both cards are only visible together inside a single day group.
    date: '07 Mar 1999',
    dateIso: OTHER_DATE,
    createdAt: '1999-03-07T12:00:00.000Z',
    legs: [
      makeLeg('f-kept', 'm-kept', 2.5, {
        homeTeam: 'Kept FC',
        awayTeam: 'Retained United',
      }),
    ],
  });
  seedArchive(doomed, kept);

  const container = await renderApp();
  await waitForSaveReady(container);

  const menu = navButton(container, 'Saved Tickets');
  assert.ok(menu, 'expected the Saved Tickets menu item');
  await click(menu);
  await waitFor(
    () =>
      ticketCard(container, 'Doomed Slip') !== null &&
      ticketCard(container, 'Kept Slip') !== null,
    'both seeded slips in the archive'
  );
  assert.equal(archiveKeys().length, 2);

  const remove = container.querySelector<HTMLButtonElement>(
    'button[aria-label="Delete Doomed Slip"]'
  );
  assert.ok(remove, 'expected a delete control on the slip card');
  await click(remove);

  const confirm = buttonIn(container, 'Delete ticket');
  assert.ok(confirm, 'expected the delete confirmation');
  await click(confirm);

  await waitFor(
    () => localStorage.getItem(`${SAVED_TICKET_KEY_PREFIX}slip-doomed`) === null,
    'the slip key to be removed from storage'
  );
  assert.equal(
    ticketCard(container, 'Doomed Slip'),
    null,
    'the card is gone from the archive view'
  );

  // The other slip is untouched: a delete may only ever drop one key.
  const survivor = localStorage.getItem(`${SAVED_TICKET_KEY_PREFIX}slip-kept`);
  assert.ok(survivor, 'the other slip keeps its key');
  assert.equal((JSON.parse(survivor) as SavedTicket).id, 'slip-kept');
  assert.equal(archiveKeys().length, 1);
  assert.ok(
    ticketCard(container, 'Kept Slip'),
    'the other slip is still listed'
  );
});

test('loading a slip from another matchday moves the board and keeps its legs', async () => {
  seedArchive(loadedTicket());

  const container = await renderApp();
  await waitForSaveReady(container);

  const menu = navButton(container, 'Saved Tickets');
  assert.ok(menu, 'expected the Saved Tickets menu item');
  await click(menu);
  await waitFor(
    () => container.textContent?.includes('Cross-day Slip') === true,
    'the seeded slip in the archive'
  );

  await loadIntoBuilder(container);

  // The board follows the slip's matchday instead of stamping today's date.
  await waitFor(
    () => requests.some((entry) => entry.date === OTHER_DATE),
    "the slate for the slip's own matchday"
  );

  // Re-query rather than holding a node React may replace between renders.
  await waitFor(
    () => findSlipPanel(container)?.textContent?.includes('Loaded FC') === true,
    'the loaded legs in the slip'
  );
  const panel = ticketPanel(container);
  assert.equal(
    panel.textContent?.includes('Archive FC'),
    false,
    "the new matchday's own picks do not replace the loaded slip"
  );

  // The board shows the slip's matchday rather than today's.
  await waitFor(
    () => container.textContent?.includes(OTHER_DATE) === true,
    "the date bar to show the slip's matchday"
  );

  // The system recognises the loaded slip as already archived.
  const save = [...panel.querySelectorAll('button')].find(
    (button) =>
      button.disabled &&
      (button.textContent === 'Saved' || button.textContent === 'Saved to Tickets')
  );
  assert.ok(save, 'the save control reports the slip as already saved');

  // Editing the ticket makes it a new bet record, and saving that must be
  // stamped with the slip's own matchday — not with today's, which is the
  // re-dating hole this whole flow exists to close.
  const stakeInput = container.querySelector<HTMLInputElement>('#acca-stake-input');
  assert.ok(stakeInput, 'expected the stake input on the slip');
  await act(async () => {
    // Set through the prototype so React's own value tracker still sees a
    // change; assigning `stakeInput.value` is recorded by the tracker and the
    // change event is then swallowed as a no-op.
    const setter = Object.getOwnPropertyDescriptor(
      window.HTMLInputElement.prototype,
      'value'
    )?.set;
    setter?.call(stakeInput, '500');
    stakeInput.dispatchEvent(new window.Event('input', { bubbles: true }));
  });
  await waitForSaveReady(container);
  await click(requireButton(container, 'Save Ticket'));
  await waitForSaved(container);

  const reSavedKey = archiveKeys().find((key) => !key.endsWith('slip-loaded'));
  assert.ok(reSavedKey, 'the edited slip is saved as its own record');
  const reSaved = JSON.parse(
    localStorage.getItem(reSavedKey) as string
  ) as SavedTicket;
  assert.equal(
    reSaved.dateIso,
    OTHER_DATE,
    "the re-save carries the slip's own matchday, not today's"
  );
  assert.equal(reSaved.stake, 500, 'the stake edit is part of the new record');
});

test('an AI Desk add-all slip keeps its filter name through review and save', async () => {
  window.history.replaceState({}, '', '/?tab=ai');
  const baseFetch = globalThis.fetch;
  const aiPick = (fixtureId: string, marketId: string, aiScore: number) => ({
    fixtureId,
    homeTeam: 'AI Home',
    awayTeam: 'AI Away',
    competition: 'Test League',
    country: 'Testland',
    kickoffTime: '18:00 CAT',
    kickoffTimestamp: Date.now() + 6 * 60 * 60 * 1000,
    marketId,
    marketType: '1X2',
    selectionKey: '1X2-H',
    label: 'Home win',
    odds: 1.9,
    bookmaker: 'Test Feed',
    pModel: 0.75,
    pStress: 0.72,
    pFair: 0.75,
    edge: 0.05,
    ev: 0.1,
    evStress: 0.08,
    aiScore,
    band: 'Solid',
    confidence: 0.7,
    disagreement: 0.04,
    stakePct: 0.01,
    frameworkStatus: 'QUALIFIED',
    frameworkConfidence: '0.7',
    calibration: null,
    signals: {
      framework: 0.75,
      poisson: 0.74,
      provider: null,
      bookFair: 0.75,
      historyRoi: null,
      historySample: 0,
      promoted: false,
    },
    reasons: ['Test reason.'],
    risks: [],
  });
  const aiBriefing = {
    dateIso: '2026-12-11',
    displayDate: '11 Dec 2026',
    strategy: 'balanced',
    generatedAt: '2026-12-11T08:00:00.000Z',
    modelVersion: 'test',
    narrativeProvider: null,
    narrativeNote: '',
    avgClv: null,
    marketFilter: 'all',
    competitionFilter: 'all',
    summary: 'Two picks.',
    inputs: [],
    picks: [
      aiPick('f-alpha', 'f-alpha-1x2', 79),
      aiPick('f-beta', 'f-beta-1x2', 71),
    ],
    diagnostics: {
      fixturesScanned: 2,
      marketsScanned: 2,
      eligibleMarkets: 2,
      excludedStarted: 0,
      excludedNoModel: 0,
      cacheNote: '',
    },
    disclaimer: 'Research estimates, not certainties.',
  };
  const aiPerformance = {
    generatedAt: '2026-12-11T09:00:00.000Z',
    fromDateIso: null,
    toDateIso: null,
    modelVersion: null,
    sample: {
      snapshots: 0,
      dates: 0,
      archivedPicks: 0,
      dedupedPicks: 0,
      settled: 0,
      wins: 0,
      losses: 0,
      voids: 0,
      pending: 0,
      reconstructed: 0,
    },
    rows: [],
    bySource: [],
  };
  const aiTicket = {
    dateIso: '2026-12-11',
    generatedAt: '2026-12-11T08:01:00.000Z',
    riskMode: 'balanced',
    targetOdds: 2.8,
    maxLegs: 5,
    legs: [],
    totalOdds: 0,
    hitProbability: 0,
    breakEvenProbability: 0,
    evStress: 0,
    stakePct: 0,
    targetReached: false,
    reason: 'No slip.',
    risks: [],
    rejected: [],
    disclaimer: 'Research estimates, not certainties.',
  };
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    if (path.includes('/api/ai/performance')) return jsonResponse(aiPerformance);
    if (path.includes('/api/ai/briefing')) return jsonResponse(aiBriefing);
    if (path.includes('/api/ai/accumulator')) return jsonResponse(aiTicket);
    return baseFetch(input, init);
  }) as typeof fetch;

  const container = await renderApp();
  await waitFor(() => {
    const button = buttonIn(container, 'Add all visible to ticket');
    return button !== null && !button.disabled;
  }, 'an enabled AI Desk add-all button');

  const selects = container.querySelectorAll('select');
  assert.ok(selects.length >= 2, 'expected the AI Desk model controls');
  const selectSetter = Object.getOwnPropertyDescriptor(
    window.HTMLSelectElement.prototype,
    'value'
  )?.set;
  await act(async () => {
    selectSetter?.call(selects[0], 'BTTS');
    selects[0].dispatchEvent(new window.Event('change', { bubbles: true }));
  });
  const slider = container.querySelector<HTMLInputElement>('input[type="range"]');
  assert.ok(slider, 'expected the AI Desk model-score slider');
  const inputSetter = Object.getOwnPropertyDescriptor(
    window.HTMLInputElement.prototype,
    'value'
  )?.set;
  await act(async () => {
    inputSetter?.call(slider, '70');
    slider.dispatchEvent(new window.Event('input', { bubbles: true }));
  });

  await click(requireButton(container, 'Add all visible to ticket'));

  const reviewTab = navButton(container, 'Ticket Review');
  assert.ok(reviewTab, 'expected the Ticket Review tab');
  await click(reviewTab);
  await waitFor(
    () => container.querySelector('section[aria-label="Ticket Review"]') !== null,
    'the Ticket Review page'
  );
  const expectedName = 'AI Desk · BTTS · All competitions · Balanced · Score ≥70';
  assert.ok(
    (container.textContent ?? '').includes(expectedName),
    'the suggested filter name is shown in Ticket Review'
  );

  await click(requireButton(container, 'Save Ticket'));
  await waitFor(() => archiveKeys().length === 1, 'the saved AI Desk slip');
  const saved = JSON.parse(
    localStorage.getItem(archiveKeys()[0]) as string
  ) as SavedTicket;
  assert.equal(saved.name, expectedName);
  assert.deepEqual(saved.aiFilters, {
    market: 'BTTS',
    competition: 'all',
    riskMode: 'balanced',
    minScore: 70,
  });
});

test('a Ticket builder slip saves its builder shape, strategy and target', async () => {
  const container = await renderApp();
  await waitForSaveReady(container);

  await click(requireButton(ticketPanel(container), 'Safe · 3.50+'));
  await waitFor(
    () =>
      ticketPanel(container).textContent?.includes('Slate · Safe · 3.50+') ===
      true,
    'the safe preset name preview'
  );

  await click(requireButton(ticketPanel(container), 'Most Likely'));
  const expectedName = 'Slate · Custom · Most Likely · 3.50+';
  await waitFor(
    () =>
      ticketPanel(container).textContent?.includes(expectedName) === true,
    'the custom builder name preview'
  );

  const reviewTab = navButton(container, 'Ticket Review');
  assert.ok(reviewTab, 'expected the Ticket Review tab');
  await click(reviewTab);
  await waitFor(
    () => (container.textContent ?? '').includes(expectedName),
    'the builder name in Ticket Review'
  );

  await click(requireButton(container, 'Save Ticket'));
  await waitFor(() => archiveKeys().length === 1, 'the saved builder slip');
  const saved = JSON.parse(
    localStorage.getItem(archiveKeys()[0]) as string
  ) as SavedTicket;
  assert.equal(saved.name, expectedName);
  assert.deepEqual(saved.builderFilters, {
    shape: 'custom',
    strategy: 'probability',
    minOdds: 3.5,
    marketTier: null,
  });

  // Loading the saved slip restores the same name and builder controls.
  const menu = navButton(container, 'Saved Tickets');
  assert.ok(menu, 'expected the Saved Tickets menu item');
  await click(menu);
  await waitFor(
    () => ticketCard(container, expectedName) !== null,
    'the saved builder slip in the archive'
  );
  await loadIntoBuilder(container);
  await waitFor(
    () =>
      ticketPanel(container).textContent?.includes(expectedName) === true,
    'the restored builder name preview'
  );
  const probability = requireButton(ticketPanel(container), 'Most Likely');
  assert.equal(
    probability.className.includes('bg-white'),
    true,
    'the loaded slip restores its strategy control'
  );
});

test('a legacy single-array archive is split into one key per slip on mount', async () => {
  const legacy = makeTicket({
    id: 'slip-legacy',
    name: 'Legacy Slip',
    date: '07 Mar 1999',
    dateIso: OTHER_DATE,
    createdAt: '1999-03-07T12:00:00.000Z',
    legs: [
      makeLeg('f-legacy', 'm-legacy', 1.6, {
        homeTeam: 'Legacy FC',
        awayTeam: 'Archive United',
      }),
    ],
  });
  localStorage.setItem(SAVED_TICKETS_LEGACY_KEY, JSON.stringify([legacy]));

  const container = await renderApp();
  await waitForSaveReady(container);

  await waitFor(
    () => localStorage.getItem(SAVED_TICKETS_LEGACY_KEY) === null,
    'the legacy array slot to be retired'
  );
  const migrated = localStorage.getItem(
    `${SAVED_TICKET_KEY_PREFIX}slip-legacy`
  );
  assert.ok(migrated, 'the slip now lives under its own key');
  assert.equal((JSON.parse(migrated) as SavedTicket).id, 'slip-legacy');
  assert.equal(archiveKeys().length, 1, 'and is stored exactly once');
});

test('slips saved before the rebrand are shown and moved to current keys', async () => {
  const oldTicket = makeTicket({
    id: 'slip-prebrand',
    name: 'Pre-rebrand Slip',
    date: '07 Mar 1999',
    dateIso: OTHER_DATE,
    createdAt: '1999-03-07T12:00:00.000Z',
    legs: [
      makeLeg('f-prebrand', 'm-prebrand', 1.6, {
        homeTeam: 'Old FC',
        awayTeam: 'Brand United',
      }),
    ],
  });
  const oldKey = `${PRE_REBRAND_TICKET_KEY_PREFIX}${oldTicket.id}`;
  localStorage.setItem(oldKey, JSON.stringify(oldTicket));

  const container = await renderApp();
  await waitForSaveReady(container);

  const menu = navButton(container, 'Saved Tickets');
  assert.ok(menu, 'expected the Saved Tickets menu item');
  await click(menu);
  await waitFor(
    () => ticketCard(container, 'Pre-rebrand Slip') !== null,
    'the pre-rebrand slip in the archive'
  );
  await waitFor(
    () => localStorage.getItem(oldKey) === null,
    'the old-brand key to be retired'
  );
  assert.ok(
    localStorage.getItem(`${SAVED_TICKET_KEY_PREFIX}${oldTicket.id}`),
    'the slip now lives under its current key'
  );
});

test('a server archive restores slips when browser storage is empty', async () => {
  const restored = makeTicket({
    id: 'slip-server',
    name: 'Server Restored Slip',
    date: '2026-12-29',
    dateIso: '2026-12-29',
    legs: [
      makeLeg('f-restored', 'm-restored', 2, {
        homeTeam: 'Restored FC',
        awayTeam: 'Archive United',
      }),
    ],
  });
  serverArchiveTickets = [restored];

  const container = await renderApp();

  await waitFor(
    () => localStorage.getItem(`${SAVED_TICKET_KEY_PREFIX}slip-server`) !== null,
    'the server slip restored into localStorage'
  );
  assert.equal(
    navButton(container, 'Saved Tickets')?.textContent,
    'Saved Tickets1',
    'the restored slip is part of the live archive'
  );
});

test('saving a slip mirrors it to the server archive', async () => {
  const container = await renderApp();
  await waitForSaveReady(container);

  await click(requireButton(container, 'Save Ticket'));
  await waitForSaved(container);

  await waitFor(
    () => serverArchiveTickets.length === 1,
    'the server archive mirror'
  );
  assert.match(serverArchiveTickets[0].id, /^slip-/);
  assert.ok(serverArchiveTickets[0].legs.length > 0);
});

test('a slip this tab has never seen survives a save and a delete', async () => {
  const container = await renderApp();
  await waitForSaveReady(container);

  // Written after boot with no storage event: this tab holds it on disk but
  // knows nothing about it, so every write must leave it strictly alone.
  const foreign = makeTicket({
    id: 'slip-foreign',
    name: 'Foreign Slip',
    date: '07 Mar 1999',
    dateIso: OTHER_DATE,
    createdAt: '1999-03-07T13:00:00.000Z',
    legs: [
      makeLeg('f-foreign', 'm-foreign', 1.4, {
        homeTeam: 'Foreign FC',
        awayTeam: 'Unknown United',
      }),
    ],
  });
  const foreignKey = `${SAVED_TICKET_KEY_PREFIX}slip-foreign`;
  const foreignRaw = JSON.stringify(foreign);
  localStorage.setItem(foreignKey, foreignRaw);

  await click(requireButton(container, 'Save Ticket'));
  await waitForSaved(container);

  const ourKey = archiveKeys().find((key) => key !== foreignKey);
  assert.ok(ourKey, 'this tab saved a slip of its own');
  assert.equal(
    localStorage.getItem(foreignKey),
    foreignRaw,
    'a save leaves a key this tab has never seen untouched'
  );

  // Now delete this tab's own slip: only that key may go.
  const menu = navButton(container, 'Saved Tickets');
  assert.ok(menu, 'expected the Saved Tickets menu item');
  await click(menu);
  await waitFor(
    () => container.querySelector('button[aria-label^="Delete "]') !== null,
    "this tab's slip card in the archive"
  );
  const deleteControl = container.querySelector<HTMLButtonElement>(
    'button[aria-label^="Delete "]'
  );
  assert.ok(deleteControl, 'expected a delete control on the slip card');
  await click(deleteControl);

  const confirm = buttonIn(container, 'Delete ticket');
  assert.ok(confirm, 'expected the delete confirmation');
  await click(confirm);

  await waitFor(
    () => localStorage.getItem(ourKey) === null,
    "this tab's slip key to be removed"
  );
  assert.equal(
    localStorage.getItem(foreignKey),
    foreignRaw,
    'and the delete still leaves the unseen key alone'
  );
});

test('a rejected, below-floor market stays selectable as a manual pick', async () => {
  window.history.replaceState({}, '', `/?date=${REJECTED_DATE}`);
  const container = await renderApp();
  await openCardBoard(container);
  await expandMarkets(container);

  await waitFor(
    () =>
      [...container.querySelectorAll<HTMLButtonElement>('button[aria-pressed]')]
        .some((button) => button.textContent?.includes('Manual FC to win')),
    'the rejected market tile'
  );
  const tile = [
    ...container.querySelectorAll<HTMLButtonElement>('button[aria-pressed]'),
  ].find((button) => button.textContent?.includes('Manual FC to win'));
  assert.ok(tile, 'expected the Manual FC market tile');
  assert.equal(
    tile.disabled,
    false,
    'the framework is guidance on a manual click, not a gate'
  );
  assert.equal(tile.getAttribute('aria-pressed'), 'false');
  assert.match(
    tile.title ?? '',
    /Not recommended/,
    'the decision stays visible on the tile'
  );

  await click(tile);

  assert.equal(
    tile.getAttribute('aria-pressed'),
    'true',
    'the tile is highlighted'
  );
  assert.match(container.textContent ?? '', /In Ticket @/);
});

test('a qualified market highlights and enters the ticket on click', async () => {
  window.history.replaceState({}, '', `/?date=${QUALIFIED_DATE}`);
  const container = await renderApp();
  await openCardBoard(container);
  await expandMarkets(container);

  await waitFor(
    () =>
      [...container.querySelectorAll<HTMLButtonElement>('button[aria-pressed]')]
        .some((button) => button.textContent?.includes('Qualified FC to win')),
    'the qualified market tile'
  );
  const tile = [
    ...container.querySelectorAll<HTMLButtonElement>('button[aria-pressed]'),
  ].find((button) => button.textContent?.includes('Qualified FC to win'));
  assert.ok(tile, 'expected the Qualified FC market tile');
  assert.equal(tile.disabled, false, 'a qualified market is clickable');
  assert.equal(tile.getAttribute('aria-pressed'), 'true', 'the auto-builder selected it');

  await click(tile);

  assert.equal(
    tile.getAttribute('aria-pressed'),
    'false',
    'clicking a selected qualified market removes it'
  );
  assert.doesNotMatch(container.textContent ?? '', /In Ticket @/);

  await click(tile);

  assert.equal(tile.getAttribute('aria-pressed'), 'true', 'the tile is highlighted');
  assert.match(container.textContent ?? '', /In Ticket @/);
});

test('market-priced tier preset keeps server legs and discloses negative EV', async () => {
  window.history.replaceState({}, '', `/?date=${MARKET_DATE}`);
  const container = await renderApp();
  await openAccumulatorTicket(container);

  const shape = requireButton(container, 'Market Conservative · 3 legs');
  await click(shape);

  await waitFor(
    () => requests.some((request) => request.marketTier === 'conservative'),
    'a market-tier slate request'
  );
  await waitFor(
    () =>
      ticketPanel(container).textContent?.includes(
        'Market-priced likely-winners pick'
      ) === true,
    'the market-priced verdict'
  );

  const panel = ticketPanel(container);
  assert.match(panel.textContent ?? '', /No edge is claimed/);
  assert.match(panel.textContent ?? '', /Average bookmaker margin/);
  assert.equal(
    panel.querySelectorAll('button[aria-label^="Remove "]').length,
    3,
    'all tier legs survive the legacy fair-floor and framework gates'
  );
  assert.equal(
    requireButton(panel, 'Save Ticket').disabled,
    false,
    'the disclosed market-priced ticket is saveable'
  );
});

test('recently settled groups one selection recorded by several strategies', async () => {
  const repeated = settledLedgerTicket('dup-1', 'ledger-f1');
  ledgerSummary = {
    ...EMPTY_LEDGER_SUMMARY,
    tickets: 3,
    won: 1,
    lost: 2,
    recent: [
      { ...repeated, id: 'dup-b' },
      settledLedgerTicket('other', 'ledger-f2', {
        status: 'Win',
        odds: 2,
        marketLabel: 'Home Win',
      }),
      { ...repeated, id: 'dup-a' },
    ],
  };

  const container = await renderApp();
  await openSettledAnalytics(container);
  await waitFor(
    () => (container.textContent ?? '').includes('×2'),
    'the grouped repeat badge'
  );

  const text = container.textContent ?? '';
  assert.equal(
    (text.match(/Under 4\.5 Goals/g) ?? []).length,
    1,
    'the repeated selection is printed once'
  );
  assert.match(text, /×2/);
  assert.match(text, /-1\.00u/);
  assert.match(text, /Home Win/);
  assert.match(text, /\+1\.00u/);
});

test('recently settled shows featured picks, including wins, once per selection', async () => {
  pickAnalytics = {
    ...EMPTY_PICK_ANALYTICS,
    firstDateIso: '2026-12-22',
    lastDateIso: '2026-12-23',
    sampleDates: 2,
    sampleFixtures: 2,
    marketPicks: 3,
    featuredSelectionSamples: [
      {
        key: 'angle:GOALS-O2.5',
        dateIso: '2026-12-23',
        odds: 1.7,
        won: true,
        status: 'Win',
        fixtureId: 'featured-win',
        homeTeam: 'Alpha',
        awayTeam: 'Beta',
        competition: 'League',
        marketLabel: 'Over 2.5 Goals',
      },
      {
        key: 'cover:GOALS-O2.5',
        dateIso: '2026-12-23',
        odds: 1.7,
        won: true,
        status: 'Win',
        fixtureId: 'featured-win',
        homeTeam: 'Alpha',
        awayTeam: 'Beta',
        competition: 'League',
        marketLabel: 'Over 2.5 Goals',
      },
      {
        key: 'angle:1X2-H',
        dateIso: '2026-12-22',
        odds: 2,
        won: false,
        status: 'Lost',
        fixtureId: 'featured-loss',
        homeTeam: 'Gamma',
        awayTeam: 'Delta',
        competition: 'League',
        marketLabel: 'Gamma Win',
      },
    ],
  };

  const container = await renderApp();
  await openSettledAnalytics(container);
  await waitFor(
    () => (container.textContent ?? '').includes('×2'),
    'the featured repeat badge'
  );

  const text = container.textContent ?? '';
  assert.match(text, /Alpha v Beta/);
  assert.match(text, /Over 2\.5 Goals/);
  assert.match(text, /\+0\.70u/);
  assert.match(text, /Gamma v Delta/);
  assert.match(text, /-1\.00u/);
});
