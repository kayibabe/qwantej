import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import type { MarketFrameworkAssessment } from '../../framework/assessment.ts';
import type {
  AccaLeg,
  Fixture,
  MarketOption,
  MarketType,
} from '../../types/fixtures.ts';
import { makeFixture, makeLeg, makeMarket } from '../../utils/testFactories.ts';
import { buildScoredPickRows } from '../../utils/slateDesk.ts';
import { installDomTestEnv } from '../../utils/domTestEnv.ts';

installDomTestEnv();

const { act, createElement: h } = await import('react');
const { createRoot } = await import('react-dom/client');
const { AnalysisStrategyTickets } = await import(
  './AnalysisStrategyTickets.tsx'
);

type Root = ReturnType<typeof createRoot>;
let mounted: { container: HTMLElement; root: Root } | null = null;

function framework(
  marketId: string,
  pModel: number,
  pFair: number
): MarketFrameworkAssessment {
  return {
    marketId,
    selectionKey: 'GOALS-O2.5',
    status: 'QUALIFIED',
    reasonCodes: [],
    pModel,
    pFair,
    edge: pModel - pFair,
    relativeEdge: pModel / pFair - 1,
    ev: 0,
    evStress: 0,
    pStress: pModel,
    fairOdds: 1 / pFair,
    confidence: 'Medium',
    confidenceDowngrades: [],
    flags: [],
    marketContext: null,
    oddsAgeSeconds: 60,
    marketComplete: true,
    benchmarkBook: 'Book A',
    executionBook: 'Book A',
    value: null,
  };
}

function assessedMarket(
  id: string,
  label: string,
  odds: number,
  pFair: number,
  pModel: number,
  marketType: MarketType = 'Goals'
): MarketOption {
  return {
    ...makeMarket(id, odds, marketType, label),
    fairProbability: Math.round(pFair * 1000) / 10,
    framework: framework(id, pModel, pFair),
  };
}

function scheduledFixture(
  id: string,
  homeTeam: string,
  markets: MarketOption[]
): Fixture {
  return makeFixture({
    id,
    homeTeam,
    awayTeam: `${homeTeam} Rivals`,
    status: 'Scheduled',
    statusShort: 'NS',
    awaitingResult: false,
    score: { home: null, away: null },
    markets,
    allMarkets: markets,
  });
}

function sampleRows() {
  const fixtures = [
    scheduledFixture('f-primary', 'Primary FC', [
      assessedMarket('f-primary-ou-25', 'Over 2.5 Goals', 1.5, 0.85, 0.91),
    ]),
    scheduledFixture('f-strict', 'Strict FC', [
      assessedMarket('f-strict-ou-25', 'Over 2.5 Goals', 1.5, 0.82, 0.91),
    ]),
    scheduledFixture('f-volume', 'Volume FC', [
      assessedMarket('f-volume-ou-25', 'Over 2.5 Goals', 1.6, 0.75, 0.84),
    ]),
    scheduledFixture('f-blocked', 'Blocked FC', [
      assessedMarket('f-blocked-ou-u55', 'Under 5.5 Goals', 1.1, 0.85, 0.91),
    ]),
    scheduledFixture('f-nonqual', 'Nonqual FC', [
      assessedMarket('f-nonqual-ou-25', 'Over 2.5 Goals', 1.6, 0.85, 0.89),
    ]),
    scheduledFixture('f-half', 'Half FC', [
      assessedMarket(
        'f-half-ou-1h',
        'Over 0.5 Goals (1st Half)',
        1.5,
        0.85,
        0.91
      ),
    ]),
    scheduledFixture('f-btts', 'BTTS FC', [
      assessedMarket('f-btts-yes', 'BTTS Yes', 1.5, 0.85, 0.91, 'BTTS'),
    ]),
  ];
  return buildScoredPickRows(fixtures);
}

function strategySection(
  container: HTMLElement,
  id: string
): HTMLElement {
  const section = container.querySelector<HTMLElement>(
    `[data-strategy-ticket="${id}"]`
  );
  assert.ok(section, `expected the ${id} strategy section`);
  return section;
}

function normalizedText(node: HTMLElement): string {
  return (node.textContent ?? '').replace(/\s+/g, ' ').trim();
}

async function renderComponent(
  rows = sampleRows(),
  selectedLegs: AccaLeg[] = [],
  options: { goalsOnly?: boolean; onOpenTicket?: () => void } = {}
) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  mounted = { container, root };
  const calls: Array<{ fixtureId: string; marketId: string }> = [];
  const render = async (legs: AccaLeg[]) => {
    await act(async () => {
      root.render(
        h(AnalysisStrategyTickets, {
          rows,
          selectedLegs: legs,
          goalsOnly: options.goalsOnly,
          onOpenTicket: options.onOpenTicket,
          onToggleMarket: (fixture, market) =>
            calls.push({ fixtureId: fixture.id, marketId: market.id }),
        })
      );
    });
  };
  await render(selectedLegs);
  return { container, calls, rerender: render };
}

afterEach(async () => {
  if (!mounted) return;
  const { container, root } = mounted;
  mounted = null;
  await act(async () => root.unmount());
  container.remove();
});

test('two analysis strategy tickets show counts, rules and visible policy blocks', async () => {
  const { container, calls } = await renderComponent();
  const sections = container.querySelectorAll('[data-strategy-ticket]');
  assert.equal(sections.length, 2);

  const primary = strategySection(
    container,
    'market-fair-80-89-edge-5'
  );
  const volume = strategySection(container, 'market-fair-70-79-edge-8');

  const primaryText = normalizedText(primary);
  assert.match(primaryText, /Primary \/ default/);
  assert.ok(
    primaryText.includes(
      'Market fair 80\u201389.9% + Edge \u2265 5 pts'
    )
  );
  assert.ok(primaryText.includes('3 qualifying'));
  assert.ok(primaryText.includes('2 ticket-eligible'));
  assert.ok(primaryText.includes('1 research-only'));
  assert.ok(primaryText.includes('2 legs @ 2.25'));

  // The removed strict subset card is gone: no duplicate 80–89.9% edge ≥8
  // section exists, and the primary section explicitly names its scope.
  assert.equal(
    container.querySelector('[data-strategy-ticket="market-fair-80-89-edge-8"]'),
    null
  );
  assert.match(primaryText, /Scope: Goals only/);

  const volumeText = normalizedText(volume);
  assert.ok(
    volumeText.includes(
      'Market fair 70\u201379.9% + Edge \u2265 8 pts'
    )
  );
  assert.ok(volumeText.includes('1 qualifying'));
  assert.ok(volumeText.includes('1 ticket-eligible'));
  assert.ok(volumeText.includes('1 leg @ 1.60'));

  // Non-qualifiers in other families, below the edge floor, or half-time stay
  // out of every strategy ticket.
  const allText = normalizedText(container);
  assert.doesNotMatch(allText, /Nonqual FC/);
  assert.doesNotMatch(allText, /Half FC/);
  assert.doesNotMatch(allText, /BTTS FC/);

  // Policy-blocked Goals rows stay visible, with the reason on the row.
  assert.match(primaryText, /Blocked FC/);
  assert.match(primaryText, /Under 5\.5/);
  const blockedInput = primary.querySelector<HTMLInputElement>(
    'input[aria-label*="Blocked FC"]'
  );
  assert.ok(blockedInput);
  assert.equal(blockedInput.disabled, true);
  const primaryInputs = [
    ...primary.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'),
  ];
  assert.equal(primaryInputs.filter((input) => !input.disabled).length, 2);

  const addButton = primary.querySelector<HTMLButtonElement>(
    'button'
  );
  assert.ok(addButton);
  assert.equal(
    addButton.textContent?.replace(/\s+/g, ' ').trim(),
    'Add 2 eligible legs to ticket'
  );
  await act(async () => addButton.click());
  assert.deepEqual(
    new Set(calls.map((call) => call.fixtureId)),
    new Set(['f-primary', 'f-strict'])
  );
  assert.equal(calls.length, 2);
});

test('individual checks and group add follow the current ticket state', async () => {
  const selectedLeg = makeLeg('f-primary', 'f-primary-ou-25', 1.5);
  const { container, calls, rerender } = await renderComponent(
    sampleRows(),
    [selectedLeg]
  );

  const primary = strategySection(
    container,
    'market-fair-80-89-edge-5'
  );
  const primaryInput = primary.querySelector<HTMLInputElement>(
    'input[aria-label*="Primary FC"]'
  );
  assert.ok(primaryInput);
  assert.equal(primaryInput.checked, true);

  const strictInput = primary.querySelector<HTMLInputElement>(
    'input[aria-label*="Strict FC"]'
  );
  assert.ok(strictInput);
  assert.equal(strictInput.checked, false);
  await act(async () => strictInput.click());
  assert.deepEqual(calls.at(-1), {
    fixtureId: 'f-strict',
    marketId: 'f-strict-ou-25',
  });

  const addButton = primary.querySelector<HTMLButtonElement>('button');
  assert.ok(addButton);
  assert.equal(
    addButton.textContent?.replace(/\s+/g, ' ').trim(),
    'Add 1 eligible leg to ticket'
  );
  calls.length = 0;
  await act(async () => addButton.click());
  assert.deepEqual(calls, [
    { fixtureId: 'f-strict', marketId: 'f-strict-ou-25' },
  ]);

  await rerender([
    selectedLeg,
    makeLeg('f-strict', 'f-strict-ou-25', 1.5),
  ]);
  const coveredButton = primary.querySelector<HTMLButtonElement>('button');
  assert.ok(coveredButton);
  assert.equal(coveredButton.disabled, true);
  assert.equal(
    coveredButton.textContent?.replace(/\s+/g, ' ').trim(),
    'Eligible legs in ticket'
  );
});

test('strategy tickets disclose an all-markets scope and can open the ticket', async () => {
  let opens = 0;
  const { container } = await renderComponent(sampleRows(), [], {
    goalsOnly: false,
    onOpenTicket: () => {
      opens += 1;
    },
  });

  const root = container.querySelector<HTMLElement>(
    '[data-analysis-strategy-tickets]'
  );
  assert.ok(root, 'expected the strategy tickets root');
  assert.match(root.textContent ?? '', /Market scope: All markets/);

  const section = strategySection(container, 'market-fair-80-89-edge-5');
  const sectionText = section.textContent ?? '';
  assert.match(sectionText, /Scope: All markets/);
  assert.match(sectionText, /BTTS FC/, 'non-Goals families join the all-markets scope');
  const review = [...section.querySelectorAll('button')].find(
    (button) => button.textContent?.trim() === 'Review ticket →'
  );
  assert.ok(review, 'expected a Review ticket action');
  const firstButton = section.querySelector('button');
  assert.equal(
    firstButton?.textContent?.replace(/\s+/g, ' ').trim(),
    'Add 3 eligible legs to ticket',
    'the add action stays the primary first button'
  );
  await act(async () => review.click());
  assert.equal(opens, 1);
});

test('strategy tickets render honest empty states when nothing qualifies', async () => {
  const { container } = await renderComponent([]);
  const sections = [
    ...container.querySelectorAll<HTMLElement>('[data-strategy-ticket]'),
  ];
  assert.equal(sections.length, 2);
  for (const section of sections) {
    const text = normalizedText(section);
    assert.match(text, /0 qualifying/);
    assert.match(text, /No qualifying Goals picks for this strategy\./);
    const button = section.querySelector<HTMLButtonElement>('button');
    assert.ok(button);
    assert.equal(button.disabled, true);
    assert.equal(
      button.textContent?.replace(/\s+/g, ' ').trim(),
      'No eligible legs'
    );
  }
});
