import test, { afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { installDomTestEnv } from '../utils/domTestEnv.ts';

installDomTestEnv();

const { act, createElement: h } = await import('react');
const { createRoot } = await import('react-dom/client');
const { AiView } = await import('./AiView.tsx');

type Root = ReturnType<typeof createRoot>;

const originalFetch = globalThis.fetch;
let mounted: { container: HTMLElement; root: Root } | null = null;
let calls: Array<{ url: string; body: Record<string, unknown> | null }> = [];

function jsonResponse(data: unknown): Response {
  return {
    ok: true,
    status: 200,
    headers: {
      get: (name: string) =>
        name.toLowerCase() === 'content-type' ? 'application/json; charset=utf-8' : null,
    },
    json: async () => data,
  } as unknown as Response;
}

function makePick(fixtureId: string, aiScore: number) {
  return {
    fixtureId,
    homeTeam: `Home ${fixtureId}`,
    awayTeam: `Away ${fixtureId}`,
    competition: 'Test League',
    country: 'Testland',
    kickoffTime: '18:00 CAT',
    kickoffTimestamp: Date.UTC(2026, 10, 24, 16, 0),
    marketId: `${fixtureId}-1x2`,
    marketType: '1X2',
    selectionKey: 'home',
    label: 'Home win',
    odds: 2.1,
    bookmaker: 'Test book',
    pModel: 0.55,
    pStress: 0.51,
    pFair: 0.48,
    edge: 0.07,
    ev: 0.155,
    evStress: 0.071,
    aiScore,
    band: 'Solid',
    confidence: 0.7,
    disagreement: 0.04,
    stakePct: 0.01,
    frameworkStatus: 'QUALIFIED',
    frameworkConfidence: '0.7',
    calibration: null,
    signals: {
      framework: 0.55,
      poisson: 0.54,
      provider: null,
      bookFair: 0.48,
      historyRoi: null,
      historySample: 0,
      promoted: false,
    },
    reasons: ['Model edge survives the uncertainty haircut.'],
    risks: [],
  };
}

const briefing = {
  dateIso: '2026-11-24',
  displayDate: 'Tuesday, November 24, 2026',
  strategy: 'balanced',
  generatedAt: '2026-11-24T08:00:00.000Z',
  modelVersion: 'test',
  narrativeProvider: null,
  narrativeNote: '',
  avgClv: null,
  marketFilter: 'all',
  competitionFilter: 'all',
  summary: 'Three eligible picks before the model-score bar.',
  inputs: [],
  picks: [
    makePick('a', 79),
    { ...makePick('b', 65), frameworkStatus: 'REJECTED' },
    makePick('c', 55),
  ],
  diagnostics: {
    fixturesScanned: 10,
    marketsScanned: 30,
    eligibleMarkets: 3,
    excludedStarted: 0,
    excludedNoModel: 0,
    cacheNote: '',
  },
  disclaimer: 'Research estimates, not certainties.',
};

const ticket = {
  dateIso: '2026-11-24',
  generatedAt: '2026-11-24T08:01:00.000Z',
  riskMode: 'balanced',
  targetOdds: 2.5,
  maxLegs: 5,
  legs: [],
  totalOdds: 2.1,
  hitProbability: 0.55,
  breakEvenProbability: 0.476,
  evStress: 0.071,
  stakePct: 0.01,
  targetReached: false,
  reason: 'Test ticket.',
  risks: [],
  rejected: [],
  disclaimer: 'Research estimates, not certainties.',
};

const performance = {
  generatedAt: '2026-11-24T09:00:00.000Z',
  fromDateIso: null,
  toDateIso: null,
  modelVersion: null,
  sample: {
    snapshots: 2,
    dates: 1,
    archivedPicks: 9,
    dedupedPicks: 4,
    settled: 3,
    wins: 2,
    losses: 1,
    voids: 0,
    pending: 1,
    reconstructed: 1,
  },
  rows: [
    {
      key: 'overall',
      label: 'All AI Desk picks',
      settled: 3,
      wins: 2,
      losses: 1,
      voids: 0,
      hitRate: 66.7,
      roiPct: 12.5,
      profitUnits: 0.5,
      avgOdds: 2.4,
      avgAiScore: 70,
      brierModel: 0.21,
      brierFair: 0.19,
    },
  ],
  bySource: [
    {
      key: 'all',
      label: 'All snapshots',
      settled: 3,
      hitRate: 66.7,
      roiPct: 12.5,
      profitUnits: 0.5,
      brierModel: 0.21,
      brierFair: 0.19,
      residualAuc: 0.52,
    },
    {
      key: 'live',
      label: 'Live snapshots',
      settled: 2,
      hitRate: 50,
      roiPct: -10,
      profitUnits: -0.2,
      brierModel: 0.22,
      brierFair: 0.2,
      residualAuc: 0.48,
    },
    {
      key: 'reconstructed',
      label: 'Replayed snapshots',
      settled: 1,
      hitRate: 100,
      roiPct: 70,
      profitUnits: 0.7,
      brierModel: 0.19,
      brierFair: 0.18,
      residualAuc: 0.6,
    },
  ],
  accumulators: {
    sample: {
      snapshots: 2,
      archivedTickets: 3,
      dedupedTickets: 2,
      settled: 2,
      wins: 1,
      losses: 1,
      voids: 0,
      pending: 0,
      clvTickets: 2,
    },
    rows: [
      {
        key: 'overall',
        label: 'All AI Desk accumulators',
        settled: 2,
        legs: 6,
        wins: 1,
        losses: 1,
        voids: 0,
        hitRate: 50,
        roiPct: -5,
        profitUnits: -0.1,
        avgOdds: 3.2,
        avgLegs: 3,
        avgJointProbabilityPct: 28,
        brierModel: 0.24,
        brierFair: 0.25,
        logLossModel: 0.7,
        logLossFair: 0.72,
        clvSample: 2,
        avgClvPct: -1.5,
      },
    ],
    byMarket: [],
    byLeague: [],
    byOddsBand: [],
    byLegCount: [],
    flaggedSegments: [],
  },
};

async function renderAiView(
  onApplyTicket: (legs: unknown[], filters?: unknown) => void = () => {}
) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  mounted = { container, root };
  await act(async () => {
    root.render(
      h(AiView, {
        selectedDate: '2026-11-24',
        displayDate: briefing.displayDate,
        strategy: 'balanced',
        minOdds: 2.5,
        maxLegs: 5,
        canApplyTicket: true,
        onGoToSlate: () => {},
        onApplyTicket,
      })
    );
  });
  return container;
}

function buttons(container: HTMLElement, label: string): HTMLButtonElement[] {
  return [...container.querySelectorAll('button')].filter(
    (button) => button.textContent?.trim() === label
  ) as HTMLButtonElement[];
}

async function click(container: HTMLElement, label: string) {
  const button = buttons(container, label)[0];
  assert.ok(button, `expected a "${label}" button`);
  await act(async () => {
    button.click();
  });
}

async function selectOption(container: HTMLElement, index: number, value: string) {
  const select = container.querySelectorAll('select')[index];
  assert.ok(select, `expected select #${index}`);
  const setter = Object.getOwnPropertyDescriptor(
    window.HTMLSelectElement.prototype,
    'value'
  )?.set;
  await act(async () => {
    setter?.call(select, value);
    select.dispatchEvent(new window.Event('change', { bubbles: true }));
  });
}

async function setScoreBar(container: HTMLElement, value: number) {
  const slider = container.querySelector('input[type="range"]');
  assert.ok(slider, 'expected the model-score slider');
  const setter = Object.getOwnPropertyDescriptor(
    window.HTMLInputElement.prototype,
    'value'
  )?.set;
  await act(async () => {
    setter?.call(slider, String(value));
    slider.dispatchEvent(new window.Event('input', { bubbles: true }));
  });
}

beforeEach(() => {
  calls = [];
  globalThis.fetch = async (input, init) => {
    const url = input instanceof URL ? input.href : typeof input === 'string' ? input : input.url;
    let body: Record<string, unknown> | null = null;
    if (init?.body) {
      try {
        body = JSON.parse(String(init.body)) as Record<string, unknown>;
      } catch {
        body = null;
      }
    }
    calls.push({ url, body });
    if (url.includes('/api/ai/performance')) return jsonResponse(performance) as Response;
    return jsonResponse(url.includes('/api/ai/accumulator') ? ticket : briefing) as Response;
  };
});

afterEach(async () => {
  if (mounted) {
    const { container, root } = mounted;
    await act(async () => root.unmount());
    container.remove();
    mounted = null;
  }
  globalThis.fetch = originalFetch;
});

test('the ranked-picks summary and add-to-ticket buttons follow the score bar', async () => {
  const container = await renderAiView();
  const text = () => container.textContent ?? '';

  assert.match(text(), /2 selections clear the model-score bar of 60/);
  assert.equal(buttons(container, 'Add pick to ticket').length, 2);
  assert.match(text(), /Picks above bar\s*2\s*of 3 eligible/);
  assert.match(text(), /Framework rejected/);

  await setScoreBar(container, 70);
  assert.match(text(), /1 selections clear the model-score bar of 70/);
  assert.equal(buttons(container, 'Add pick to ticket').length, 1);
  assert.match(text(), /Picks above bar\s*1\s*of 3 eligible/);
  assert.doesNotMatch(text(), /Framework rejected/);

  await setScoreBar(container, 90);
  assert.match(text(), /No priced selection .* clears the model-score bar of 90/);
  assert.equal(buttons(container, 'Add pick to ticket').length, 0);
  assert.equal(buttons(container, 'Lower threshold to 40').length, 1);
});

test('the model controls drive the briefing and ticket requests', async () => {
  const container = await renderAiView();
  calls = [];

  await selectOption(container, 0, '1X2');
  assert.ok(
    calls.some(
      (call) =>
        call.url.includes('/api/ai/briefing') && call.body?.marketFilter === '1X2'
    ),
    'the market select refetches the briefing'
  );

  calls = [];
  await selectOption(container, 2, 'conservative');
  assert.ok(
    !calls.some((call) => call.url.includes('/api/ai/briefing')),
    'risk mode only shapes the ticket, so it must not refetch the briefing'
  );

  await setScoreBar(container, 70);
  calls = [];
  await click(container, 'Build research ticket');

  const build = calls.find((call) => call.url.includes('/api/ai/accumulator'));
  assert.ok(build, 'the button requests a ticket');
  assert.equal(build.body?.riskMode, 'conservative');
  assert.equal(build.body?.minScore, 70);
  assert.equal(build.body?.maxLegs, 5);
  assert.equal(build.body?.targetOdds, 2.5);
});

test('Add all to slip carries the active model filters', async () => {
  const applied: Array<{ legs: unknown[]; filters: unknown }> = [];
  const container = await renderAiView((legs, filters) => {
    applied.push({ legs, filters });
  });

  await selectOption(container, 0, 'BTTS');
  await selectOption(container, 1, 'Test League');
  await selectOption(container, 2, 'conservative');
  await setScoreBar(container, 70);
  await click(container, 'Add all visible to ticket');

  assert.equal(applied.length, 1);
  assert.equal(applied[0].legs.length, 1);
  assert.deepEqual(applied[0].filters, {
    market: 'BTTS',
    competition: 'Test League',
    riskMode: 'conservative',
    minScore: 70,
  });
});

test('settled history loads with the page and splits live from replayed', async () => {
  const container = await renderAiView();
  const text = container.textContent ?? '';

  assert.match(text, /Live snapshots/);
  assert.match(text, /Replayed snapshots/);
  assert.match(text, /0\.210 \/ 0\.190/);
  assert.match(text, /edge AUC 0\.480/);
});

test('the coverage strip reports what the models actually read', async () => {
  const container = await renderAiView();
  const text = container.textContent ?? '';

  assert.match(text, /10\s*fixtures/);
  assert.match(text, /30\s*priced selections/);
  assert.match(text, /3\s*cleared the gates/);
  assert.match(text, /test · generated 10:00/);
});

test('the ticket generates itself once the briefing lands', async () => {
  const container = await renderAiView();

  const built = calls.find((call) => call.url.includes('/api/ai/accumulator'));
  assert.ok(built, 'mount builds a ticket without a click');
  assert.equal(built.body?.minScore, 60);
  assert.equal(buttons(container, 'Regenerate').length, 1);
});

test('a ticket built at an older score bar is hidden after the bar moves', async () => {
  const container = await renderAiView();
  assert.equal(buttons(container, 'Regenerate').length, 1);

  await setScoreBar(container, 70);
  assert.equal(buttons(container, 'Regenerate').length, 0);
  assert.equal(buttons(container, 'Build now').length, 1);
});
