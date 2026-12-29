import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import type { MarketOption } from '../../types/fixtures.ts';
import type { ScoredPickRow } from '../../utils/slateDesk.ts';
import { DEFAULT_SLATE_FILTER_STATE } from '../../utils/slateFilterState.ts';
import type { SlateFilterState } from '../../utils/slateFilterState.ts';
import { makeFixture, makeMarket } from '../../utils/testFactories.ts';
import { installDomTestEnv } from '../../utils/domTestEnv.ts';

installDomTestEnv();

const { act, createElement: h } = await import('react');
const { createRoot } = await import('react-dom/client');
const { ScoredPicksView } = await import('./ScoredPicksView.tsx');

type Root = ReturnType<typeof createRoot>;
let mounted: { container: HTMLElement; root: Root } | null = null;

/** One scored row with a known market identity and probability pair. */
function makeRow(
  market: MarketOption,
  overrides: Partial<ScoredPickRow> = {}
): ScoredPickRow {
  const fixture = makeFixture({ id: `f-${market.id}` });
  return {
    key: `${fixture.id}:${market.id}`,
    fixtureId: fixture.id,
    fixture,
    market,
    marketType: market.marketType,
    family: 'Both Teams to Score',
    selectionKey: 'BTTS-YES',
    selectionLabel: 'BTTS Yes',
    kickoffTime: fixture.kickoffTime,
    kickoffTimestamp: fixture.kickoffTimestamp ?? null,
    score: null,
    state: 'Scheduled',
    result: 'Pending',
    frameworkStatus: 'QUALIFIED',
    qualified: true,
    confidence: 'Medium',
    modelProbability: 66,
    bookProbability: 60,
    edgePts: 6,
    odds: market.odds,
    ...overrides,
  };
}

function buttonByText(container: HTMLElement, text: string): HTMLButtonElement {
  const button = [...container.querySelectorAll('button')].find((item) =>
    item.textContent?.includes(text)
  );
  assert.ok(button, `expected a "${text}" button`);
  return button as HTMLButtonElement;
}

/** One family chip from the top row, matched on its leading label. */
function familyChip(container: HTMLElement, label: string): HTMLButtonElement {
  const group = container.querySelector('[aria-label="Filter by market"]');
  assert.ok(group, 'family chips should be a named group');
  const button = [...group.querySelectorAll('button')].find((item) =>
    item.textContent?.startsWith(label)
  );
  assert.ok(button, `expected a "${label}" family chip`);
  return button as HTMLButtonElement;
}

/** The market chips currently on screen, by visible text. */
function marketChipLabels(container: HTMLElement): string[] {
  const group = container.querySelector('[aria-label="Filter by market selection"]');
  if (!group) return [];
  return [...group.querySelectorAll('button')].map(
    (button) => button.textContent ?? ''
  );
}

/** The view-local "Sweetspot only" checkbox in the family banner. */
function sweetspotToggle(container: HTMLElement): HTMLInputElement {
  const label = [...container.querySelectorAll('label')].find((item) =>
    item.textContent?.includes('Sweetspot only')
  );
  assert.ok(label, 'expected a "Sweetspot only" toggle');
  const input = label.querySelector('input[type="checkbox"]');
  assert.ok(input, 'expected the toggle to be a checkbox');
  return input as HTMLInputElement;
}

async function renderView(
  initial: Partial<SlateFilterState> = {},
  rowOverrides?: ScoredPickRow[]
): Promise<{
  container: HTMLElement;
  calls: SlateFilterState[];
  rerender: () => Promise<void>;
}> {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  mounted = { container, root };
  const calls: SlateFilterState[] = [];
  let filters: SlateFilterState = { ...DEFAULT_SLATE_FILTER_STATE, ...initial };

  const props = () => ({
    rows: rowOverrides ?? [
      makeRow(makeMarket('1001-btts-yes', 1.8, 'BTTS', 'BTTS Yes')),
      makeRow(makeMarket('1001-btts-no', 2.4, 'BTTS', 'BTTS No'), {
        selectionKey: 'BTTS-NO',
        selectionLabel: 'BTTS No',
        modelProbability: 45,
        bookProbability: 42,
        edgePts: -3,
        qualified: false,
        frameworkStatus: 'REJECTED',
      }),
      makeRow(makeMarket('1001-ou-25', 2.0, 'Goals', 'Over 2.5 Goals'), {
        family: 'Goals',
        selectionKey: 'GOALS-O2.5',
        selectionLabel: 'Over 2.5 Goals',
        modelProbability: 50,
        bookProbability: 48,
        edgePts: 2,
      }),
    ],
    familyRecords: [],
    filters,
    onFiltersChange: (next: SlateFilterState) => calls.push(next),
    selectedLegs: [],
    maxLegs: 4,
    onToggleMarket: () => {},
    onOpenTicket: () => {},
  });

  await act(async () => {
    root.render(h(ScoredPicksView, props()));
  });

  // The app is the state owner: fold the last emitted state back in the way
  // App does before the next click.
  const rerender = async () => {
    filters = calls.at(-1) ?? filters;
    await act(async () => {
      root.render(h(ScoredPicksView, props()));
    });
  };

  return { container, calls, rerender };
}

afterEach(async () => {
  if (!mounted) return;
  const { container, root } = mounted;
  await act(async () => root.unmount());
  container.remove();
  mounted = null;
});

test('the probability chips and basis write the shared filter state', async () => {
  const { container, calls, rerender } = await renderView();

  await act(async () => {
    buttonByText(container, '≥70%').click();
  });
  assert.equal(calls.at(-1)?.minProbability, 70);

  await rerender();
  await act(async () => {
    buttonByText(container, 'Model %').click();
  });
  assert.equal(calls.at(-1)?.probabilityBasis, 'model');
  // The patch preserves everything else in the shared state.
  assert.equal(calls.at(-1)?.minProbability, 70);
});

test('advanced market chips toggle the shared market selection', async () => {
  const { container, calls } = await renderView({ marketType: 'BTTS' });

  await act(async () => {
    buttonByText(container, 'Advanced filters').click();
  });
  await act(async () => {
    buttonByText(container, 'BTTS No').click();
  });

  assert.deepEqual(calls.at(-1)?.marketSelections, ['BTTS-NO']);
  assert.equal(
    calls.at(-1)?.marketType,
    'BTTS',
    'the drill-down stays open while picking inside it'
  );
});

test('a family chip scopes the market chips to its family', async () => {
  const { container } = await renderView({ marketType: 'BTTS' });
  await act(async () => {
    buttonByText(container, 'Advanced filters').click();
  });

  const labels = marketChipLabels(container);
  assert.ok(labels.some((text) => text.includes('BTTS Yes')));
  assert.ok(labels.some((text) => text.includes('BTTS No')));
  assert.ok(!labels.some((text) => text.includes('Over 2.5 Goals')));
  assert.match(container.textContent ?? '', /Both Teams to Score chips/);
});

test('switching family drops market chips it no longer shows', async () => {
  const { container, calls } = await renderView({
    marketType: 'BTTS',
    marketSelections: ['BTTS-NO'],
  });

  await act(async () => {
    familyChip(container, 'Goals').click();
  });

  assert.equal(calls.at(-1)?.marketType, 'Goals');
  assert.deepEqual(
    calls.at(-1)?.marketSelections,
    [],
    'a chip hidden by the new family must not keep filtering'
  );
});

test('active pick filters surface removable chips and reset restores defaults', async () => {
  const { container, calls } = await renderView({
    marketType: 'BTTS',
    minOddsInput: '2.00',
  });
  const bar = container.querySelector<HTMLElement>('[data-active-pick-filters]');
  assert.ok(bar, 'expected the active filter summary');
  assert.match(bar.textContent ?? '', /2 filters active/);
  assert.match(bar.textContent ?? '', /Market: Both Teams to Score/);
  assert.match(bar.textContent ?? '', /Odds ≥2\.00/);

  await act(async () => {
    buttonByText(bar, 'Reset filters').click();
  });
  const next = calls.at(-1);
  assert.ok(next, 'expected reset to write the shared filter state');
  assert.equal(next.marketType, 'all');
  assert.deepEqual(next.marketSelections, []);
  assert.equal(next.minOddsInput, '');
  assert.equal(next.minProbability, 0);
});

test('decision rows lead with the priced decision and keep research behind a disclosure', async () => {
  const pricedAt = new Date(Date.now() - 4 * 60_000).toISOString();
  const market = {
    ...makeMarket('dec-ou-25', 1.72, 'Goals', 'Over 2.5 Goals'),
    framework: {
      flags: ['DRAW_RISK'],
      reasonCodes: [],
    } as unknown as MarketOption['framework'],
  };
  const rows = [
    makeRow(market, {
      family: 'Goals',
      selectionKey: 'GOALS-O2.5',
      selectionLabel: 'Over 2.5 Goals',
      modelProbability: 64,
      bookProbability: 58,
      edgePts: 6,
      calibratedProbability: 62.5,
      usedProbability: 60.1,
      edgeUsedPts: 2.1,
      bookmaker: 'Book A',
      pricedAt,
    }),
  ];
  const { container } = await renderView({ marketType: 'Goals' }, rows);
  const row = container.querySelector<HTMLElement>('[data-pick-row]');
  assert.ok(row, 'expected a decision row');
  const rowText = row.textContent ?? '';
  assert.match(rowText, /Over 2\.5 Goals/);
  assert.match(rowText, /@Book A/);
  assert.match(rowText, /[0-9]+m ago/);
  assert.match(rowText, /Risk flags:.*Draw risk/);

  const decision = row.querySelector('dl');
  assert.ok(decision, 'expected the decision metrics');
  const decisionText = decision.textContent ?? '';
  assert.match(decisionText, /Model win %/);
  assert.match(decisionText, /Market fair %/);
  assert.match(decisionText, /Edge \(pp\)/);
  assert.match(decisionText, /1\.72/);
  assert.match(decisionText, /64%/);
  assert.match(decisionText, /58%/);
  assert.match(decisionText, /\+6\.0/);
  assert.match(decisionText, /1u/);
  assert.match(decisionText, /Qualification/);
  assert.doesNotMatch(
    decisionText,
    /Confidence|Calibrated model|Used probability|Sweetspot rule|Market ROI/
  );

  const research = row.querySelector<HTMLDetailsElement>(
    'details[data-research-detail]'
  );
  assert.ok(research, 'expected research metrics behind a disclosure');
  assert.equal(research.open, false, 'research detail starts collapsed');
  assert.match(research.textContent ?? '', /Confidence/);
  assert.match(research.textContent ?? '', /Market ROI/);
  assert.match(research.textContent ?? '', /Calibrated model/);
  assert.match(research.textContent ?? '', /Used probability/);
  assert.match(research.textContent ?? '', /Sweetspot rule/);
});

test('a saved floor narrows the pick list on first render', async () => {
  const { container } = await renderView({ minProbability: 60 });
  const rows = container.querySelectorAll('[data-pick-row]');
  // 60% floor: the 66/60 row passes, the 45/42 row does not.
  assert.equal(rows.length, 1);
});

test('a saved Goals fair band narrows Goal rows only', async () => {
  const rows = [
    makeRow(makeMarket('1001-btts-yes', 1.8, 'BTTS', 'BTTS Yes')),
    makeRow(makeMarket('1001-ou-25', 2.0, 'Goals', 'Over 2.5 Goals'), {
      family: 'Goals',
      selectionKey: 'GOALS-O2.5',
      selectionLabel: 'Over 2.5 Goals',
      modelProbability: 50,
      bookProbability: 48,
      edgePts: 2,
    }),
    makeRow(makeMarket('1001-ou-35', 1.7, 'Goals', 'Over 3.5 Goals'), {
      family: 'Goals',
      selectionKey: 'GOALS-O3.5',
      selectionLabel: 'Over 3.5 Goals',
      modelProbability: 58,
      bookProbability: 55,
      edgePts: 3,
    }),
  ];
  const { container } = await renderView(
    { marketFairBands: ['50-59.9'] },
    rows
  );
  // BTTS Yes stays; Over 3.5 Goals is in band; Over 2.5 Goals (48) is outside.
  assert.equal(container.querySelectorAll('[data-pick-row]').length, 2);
});

test('Goals fair band chips write canonical bands to shared state', async () => {
  const { container, calls, rerender } = await renderView({
    marketType: 'Goals',
  });

  await act(async () => {
    buttonByText(container, 'Advanced filters').click();
  });
  await act(async () => {
    buttonByText(container, '50–59.9%').click();
  });
  assert.deepEqual(calls.at(-1)?.marketFairBands, ['50-59.9']);

  await rerender();
  await act(async () => {
    buttonByText(container, '90–99.9%').click();
  });
  assert.deepEqual(calls.at(-1)?.marketFairBands, ['50-59.9', '90-99.9']);
});

test('leaving Goals clears and hides the Goals fair band chips', async () => {
  const { container, calls, rerender } = await renderView({
    marketType: 'Goals',
    marketFairBands: ['80-89.9'],
  });
  assert.ok(
    container.querySelector(
      '[aria-label="Filter Goals picks by market fair probability band"]'
    )
  );

  await act(async () => {
    familyChip(container, 'Both Teams to Score').click();
  });
  assert.equal(calls.at(-1)?.marketType, 'BTTS');
  assert.deepEqual(calls.at(-1)?.marketFairBands, []);

  await rerender();
  assert.equal(
    container.querySelector(
      '[aria-label="Filter Goals picks by market fair probability band"]'
    ),
    null
  );
});

test('markets of one match fold into a single expandable group', async () => {
  const fixture = makeFixture({ id: 'f-shared' });
  const rows = [
    makeRow(makeMarket('shared-btts', 1.8, 'BTTS', 'BTTS Yes'), {
      fixture,
      fixtureId: fixture.id,
      key: 'f-shared:btts',
      edgePts: 4,
    }),
    makeRow(makeMarket('shared-ou', 2.0, 'Goals', 'Over 2.5 Goals'), {
      fixture,
      fixtureId: fixture.id,
      key: 'f-shared:ou',
      selectionLabel: 'Over 2.5 Goals',
      edgePts: 9,
    }),
  ];

  const { container } = await renderView({}, rows);
  const groups = container.querySelectorAll(
    'section[aria-label="Home FC v Away FC"]'
  );
  assert.equal(groups.length, 1, 'one group per match');
  assert.equal(
    container.querySelectorAll('[data-pick-row]').length,
    0,
    'a multi-market group starts collapsed'
  );
  assert.match(container.textContent ?? '', /2 markets/);
  assert.match(container.textContent ?? '', /Over 2\.5 Goals \(\+9\.0\)/);

  await act(async () => {
    buttonByText(container, 'Show 2').click();
  });
  const marketRows = container.querySelectorAll('[data-pick-row]');
  assert.equal(marketRows.length, 2);
  assert.match(
    marketRows[0].textContent ?? '',
    /Over 2\.5 Goals/
  );
  assert.doesNotMatch(
    marketRows[0].textContent ?? '',
    /Preferred/,
    'the desk ranks a pick but never calls it the only choice'
  );
});

test('the Goals tab opens with all assessed picks and sweetspot is opt-in', async () => {
  const rows = [
    makeRow(makeMarket('g-u25', 1.8, 'Goals', 'Under 2.5 Goals'), {
      family: 'Goals',
      selectionKey: 'GOALS-U2.5',
      selectionLabel: 'Under 2.5 Goals',
      modelProbability: 66,
      bookProbability: 55,
      edgePts: 11,
    }),
    makeRow(makeMarket('g-o25', 2.0, 'Goals', 'Over 2.5 Goals'), {
      family: 'Goals',
      selectionKey: 'GOALS-O2.5',
      selectionLabel: 'Over 2.5 Goals',
      modelProbability: 60,
      bookProbability: 50,
      edgePts: 10,
    }),
    makeRow(makeMarket('g-u35', 1.6, 'Goals', 'Under 3.5 Goals'), {
      family: 'Goals',
      selectionKey: 'GOALS-U3.5',
      selectionLabel: 'Under 3.5 Goals',
      modelProbability: 70,
      bookProbability: 60,
      edgePts: 10,
    }),
  ];
  const { container } = await renderView({ marketType: 'Goals' }, rows);

  // Sweetspot is an opt-in insight: every assessed Goals pick is visible on
  // first render, with the rule counts in the banner.
  assert.equal(container.querySelectorAll('[data-pick-row]').length, 3);
  const text = container.textContent ?? '';
  assert.match(text, /Goals sweetspot/);
  assert.match(
    text,
    /Goals Under 2\.5 · model >= 65% · decimal odds 1\.70-2\.20 · used EV > 0 · not rejected/
  );
  assert.match(text, /3 picks \(1 Under 2\.5\) · 1 sweetspot/);
  assert.match(text, /Under 2\.5 Goals/);
  assert.match(text, /Over 2\.5 Goals/);
  assert.match(text, /Under 3\.5 Goals/);
  assert.equal(sweetspotToggle(container).checked, false);

  await act(async () => {
    sweetspotToggle(container).click();
  });
  assert.equal(sweetspotToggle(container).checked, true);
  assert.equal(container.querySelectorAll('[data-pick-row]').length, 1);
  const narrowed = container.textContent ?? '';
  assert.match(narrowed, /Under 2\.5 Goals/);
  assert.doesNotMatch(narrowed, /Over 2\.5 Goals/);
  assert.doesNotMatch(narrowed, /Under 3\.5 Goals/);
});

test('Double Chance and Match Result tabs show all picks until sweetspot is opted in', async () => {
  const rows = [
    makeRow(makeMarket('dc-x2', 1.5, 'Double Chance', 'X2 (Draw or Away)'), {
      family: 'Double Chance',
      selectionKey: 'DC-X2',
      selectionLabel: 'X2 (Draw or Away)',
      modelProbability: 80,
      bookProbability: 65,
      edgePts: 15,
    }),
    makeRow(makeMarket('dc-12', 1.4, 'Double Chance', '12 (Home or Away)'), {
      family: 'Double Chance',
      selectionKey: 'DC-12',
      selectionLabel: '12 (Home or Away)',
      modelProbability: 85,
      bookProbability: 70,
      edgePts: 15,
    }),
    makeRow(makeMarket('x-a', 2.0, '1X2', 'Away Win'), {
      family: 'Match Result',
      selectionKey: '1X2-A',
      selectionLabel: 'Away Win',
      modelProbability: 55,
      bookProbability: 46,
      edgePts: 9,
    }),
    makeRow(makeMarket('x-h', 2.0, '1X2', 'Home Win'), {
      family: 'Match Result',
      selectionKey: '1X2-H',
      selectionLabel: 'Home Win',
      modelProbability: 65,
      bookProbability: 50,
      edgePts: 15,
    }),
  ];
  const { container, rerender } = await renderView(
    { marketType: 'Double Chance' },
    rows
  );

  assert.equal(container.querySelectorAll('[data-pick-row]').length, 2);
  let text = container.textContent ?? '';
  assert.match(text, /Double Chance sweetspot/);
  assert.match(
    text,
    /Double Chance X2 · model >= 75% · decimal odds 1\.30-1\.70 · used EV > 0 · not rejected/
  );
  assert.match(text, /X2 \(Draw or Away\)/);
  assert.match(text, /12 \(Home or Away\)/);

  await act(async () => {
    sweetspotToggle(container).click();
  });
  assert.equal(container.querySelectorAll('[data-pick-row]').length, 1);
  text = container.textContent ?? '';
  assert.match(text, /X2 \(Draw or Away\)/);
  assert.doesNotMatch(text, /12 \(Home or Away\)/);

  await act(async () => {
    familyChip(container, 'Match Result').click();
  });
  await rerender();
  assert.equal(container.querySelectorAll('[data-pick-row]').length, 2);
  text = container.textContent ?? '';
  assert.match(text, /Match Result sweetspot \(provisional\)/);
  assert.match(
    text,
    /Match Result Away win · model >= 50% · decimal odds 1\.70-2\.20 · used EV > 0 · not rejected/
  );
  assert.match(text, /Away Win/);
  assert.match(text, /Home Win/);

  await act(async () => {
    sweetspotToggle(container).click();
  });
  assert.equal(container.querySelectorAll('[data-pick-row]').length, 1);
  text = container.textContent ?? '';
  assert.match(text, /Away Win/);
  assert.doesNotMatch(text, /Home Win/);
});

test('the BTTS tab keeps its baseline rule and bad-zone banner', async () => {
  const rows = [
    makeRow(makeMarket('b-yes-good', 1.45, 'BTTS', 'BTTS Yes'), {
      modelProbability: 75,
      bookProbability: 62,
      edgePts: 13,
    }),
    makeRow(makeMarket('b-yes-bad', 1.4, 'BTTS', 'BTTS Yes'), {
      selectionKey: 'BTTS-YES',
      selectionLabel: 'BTTS Yes',
      modelProbability: 54,
      bookProbability: 50,
      edgePts: 4,
    }),
    makeRow(makeMarket('b-no', 1.4, 'BTTS', 'BTTS No'), {
      selectionKey: 'BTTS-NO',
      selectionLabel: 'BTTS No',
      modelProbability: 80,
      bookProbability: 70,
      edgePts: 10,
    }),
  ];
  const { container } = await renderView({ marketType: 'BTTS' }, rows);

  assert.equal(container.querySelectorAll('[data-pick-row]').length, 3);
  const text = container.textContent ?? '';
  assert.match(text, /BTTS sweetspot \(legacy\)/);
  assert.match(
    text,
    /BTTS Yes · model >= 65% · decimal odds 1\.30-1\.50 · used EV > 0 · edge over fair >= 5pp · not rejected/
  );
  assert.match(text, /3 picks \(2 Yes\) · 1 sweetspot · 1 bad-zone/);

  await act(async () => {
    sweetspotToggle(container).click();
  });
  assert.equal(container.querySelectorAll('[data-pick-row]').length, 1);
  assert.match(container.textContent ?? '', /BTTS Yes/);
  assert.doesNotMatch(container.textContent ?? '', /BTTS No/);
});
