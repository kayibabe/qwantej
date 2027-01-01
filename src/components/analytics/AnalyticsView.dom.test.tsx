import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import type {
  MarketAnalyticsResponse,
  MarketAnalyticsRow,
  PickAnalyticsResponse,
} from '../../types/analytics.ts';
import { installDomTestEnv } from '../../utils/domTestEnv.ts';

installDomTestEnv();

const { act, createElement: h } = await import('react');
const { createRoot } = await import('react-dom/client');
const { AnalyticsView } = await import('../AnalyticsView.tsx');

type Root = ReturnType<typeof createRoot>;
let mounted: { container: HTMLElement; root: Root } | null = null;
let originalFetch: typeof fetch;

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

const marketRow = (
  overrides: Partial<MarketAnalyticsRow> & { key: string; label: string }
): MarketAnalyticsRow => ({
  marketType: '1X2',
  settled: 2,
  wins: 1,
  losses: 1,
  voids: 0,
  hitRate: 50,
  stake: 2,
  returns: 2,
  netPnl: 0,
  roi: 0,
  avgOdds: 2,
  avgProbability: 50,
  ...overrides,
});

const baseAnalytics: PickAnalyticsResponse = {
  strategy: 'balanced',
  generatedAt: '2026-12-23T00:00:00.000Z',
  firstDateIso: '2026-12-01',
  lastDateIso: '2026-12-23',
  sampleDates: 1,
  sampleFixtures: 1,
  marketPicks: 2,
  stakePerPick: 1,
  priceQuality: { prematch: 2, live: 0, unknown: 0 },
  featured: [],
  featuredBySelection: [],
  marketsByType: [marketRow({ key: '1X2', label: '1X2' })],
  marketsBySelection: [
    marketRow({ key: '1X2-H', label: 'Home Win', avgOdds: 1.8 }),
    marketRow({ key: '1X2-A', label: 'Away Win', avgOdds: 3.2 }),
  ],
  daily: [],
  featuredSelectionSamples: [],
};

const filteredMarkets: MarketAnalyticsResponse = {
  strategy: 'balanced',
  generatedAt: baseAnalytics.generatedAt,
  minOdds: 2.5,
  marketPicks: 1,
  marketsByType: [
    marketRow({
      key: 'Goals',
      label: 'Goals',
      marketType: 'Goals',
      settled: 1,
      wins: 1,
      losses: 0,
      netPnl: 1.1,
      roi: 110,
      avgOdds: 2.5,
    }),
  ],
  marketsBySelection: [
    marketRow({
      key: 'GOALS-O2.5',
      label: 'Over 2.5 Goals',
      marketType: 'Goals',
      settled: 1,
      wins: 1,
      losses: 0,
      netPnl: 1.1,
      roi: 110,
      avgOdds: 2.5,
    }),
  ],
};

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
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
  }
  throw new Error(`Timed out waiting for ${label}`);
}

afterEach(async () => {
  globalThis.fetch = originalFetch;
  if (!mounted) return;
  const { container, root } = mounted;
  mounted = null;
  await act(async () => root.unmount());
  container.remove();
});

test('the markets odds floor asks the server for pick-level filtered rows', async () => {
  const requests: Array<{ path: string; minOdds?: number }> = [];
  originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    let minOdds: number | undefined;
    if (init?.body) {
      try {
        const parsed = JSON.parse(String(init.body)) as { minOdds?: number };
        minOdds = parsed.minOdds;
      } catch {
        minOdds = undefined;
      }
    }
    requests.push({ path, minOdds });
    if (path.includes('/api/analytics/picks')) return jsonResponse(baseAnalytics);
    if (path.includes('/api/analytics/refresh')) {
      return jsonResponse({
        checkedDates: [],
        refreshedDates: [],
        changedDates: [],
        errors: [],
      });
    }
    if (path.includes('/api/analytics/markets')) {
      return jsonResponse(filteredMarkets);
    }
    if (path.includes('/api/ledger/summary')) {
      return jsonResponse({ settledStake: 0 });
    }
    return jsonResponse({});
  }) as typeof fetch;

  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  mounted = { container, root };

  await act(async () => {
    root.render(
      h(AnalyticsView, {
        strategy: 'balanced',
        strategyName: 'Balanced',
        minOdds: 1.2,
        maxLegs: 5,
        sources: [],
        displayDate: '23 Dec 2026',
        cachedAt: '2026-12-23T00:00:00.000Z',
        activeSection: 'markets',
        onSectionChange: () => {},
        onGoToSlate: () => {},
        role: 'pro',
      })
    );
  });

  await waitFor(
    () => container.querySelector<HTMLInputElement>('#markets-min-odds') !== null,
    'the odds filter input'
  );
  const oddsInput = container.querySelector<HTMLInputElement>('#markets-min-odds')!;
  assert.equal(oddsInput.getAttribute('aria-label'), 'Minimum odds');
  assert.equal(
    container.querySelector('#markets-min-avg-odds'),
    null,
    'only the pick-level odds selector is shown'
  );

  await typeInto(oddsInput, '2.5');

  await waitFor(
    () =>
      requests.some(
        (request) =>
          request.path.includes('/api/analytics/markets') &&
          request.minOdds === 2.5
      ),
    'the odds-filtered market request'
  );
  await waitFor(
    () => (container.querySelector('table')?.textContent ?? '').includes('Goals'),
    'the recalculated market rows'
  );
  assert.equal(
    (container.querySelector('table')?.textContent ?? '').includes('1X2'),
    false
  );
});
