import test from 'node:test';
import assert from 'node:assert/strict';
import { installDomTestEnv } from '../../utils/domTestEnv.ts';
import { makeFixture, makeMarket } from '../../utils/testFactories.ts';
import type { ValueVerdict } from '../../utils/valueVerdict.ts';
import type { FixtureCardModel } from './fixtureShared.ts';

installDomTestEnv();

const { act, createElement: h } = await import('react');
const { createRoot } = await import('react-dom/client');
const { ValueDecision } = await import('./ValueDecision.tsx');

function verdict(overrides: Partial<ValueVerdict> = {}): ValueVerdict {
  const market = makeMarket('f-1x2-h', 1.95, '1X2', 'Home FC Win');
  return {
    state: 'value',
    market,
    framework: null,
    frameworkStatus: 'QUALIFIED',
    numbers: {
      pModel: 58,
      pFair: 52,
      edgePts: 6,
      ev: 0.131,
      evStress: 0.1018,
      fairOdds: 1.7241,
      impliedPct: 51.3,
      edgeVsPricePts: 6.7,
      fairBookOdds: 1.9231,
      priceVsBreakEvenPct: 13.1,
      confidence: 'High',
      oddsAgeSeconds: 120,
      marketComplete: true,
      staked: false,
      stakeUnits: null,
      sampleHome: 20,
      sampleAway: 18,
      leagueMatches: 380,
      closingOdds: null,
      clvPct: null,
    },
    priceQuality: 'prematch',
    eligible: true,
    reason: null,
    reasons: [],
    ...overrides,
  };
}

function model(overrides: Partial<FixtureCardModel> = {}): FixtureCardModel {
  return {
    fixture: makeFixture({ id: 'f', status: 'Scheduled', markets: [] }),
    isExpanded: false,
    activeLeg: null,
    displayMarkets: [],
    marketPoolSize: 0,
    tableMarkets: [],
    deepAnalysis: undefined,
    isAnalyzing: false,
    analysisError: undefined,
    homeForm: 'W-W-D',
    awayForm: 'L-W-L',
    hasScore: false,
    hasHalftime: false,
    pickMarket: null,
    pickLabel: 'Recommended',
    matchState: null,
    angle: null,
    valueVerdict: verdict(),
    ticketImpact: null,
    angleOutcome: null,
    coverOutcome: null,
    analystNote: null,
    noteBand: null,
    noteOutcome: null,
    modelAdviceOutcome: null,
    weeklyExposure: null,
    shortestPrice: null,
    isPreMatch: true,
    isSettled: false,
    modelEdge: null,
    showModelEdge: false,
    marketChipsActive: false,
    ...overrides,
  };
}

async function render(card: FixtureCardModel): Promise<HTMLElement> {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(h(ValueDecision, { model: card, compact: false }));
  });
  return container;
}

test('a value verdict shows the model and the fair book, never one as the other', async () => {
  const container = await render(model());
  const text = container.textContent ?? '';

  assert.match(text, /Recommended/);
  assert.match(text, /58\.0% our rating/);
  assert.match(text, /52\.0% market fair/);
  assert.match(text, /51\.3% odds imply/);
  assert.match(text, /Edge over fair \+6\.0 pts/);
  assert.match(text, /Edge over the odds \+6\.7 pts/);
  assert.match(text, /Expected return \+13\.1%/);
  assert.match(text, /Price 1\.95 is 13\.1% above the 1\.72 minimum odds/);
  assert.match(text, /Show the numbers/);
});

test('a rejected market is a no-bet with its reason, not a recommendation', async () => {
  const container = await render(
    model({
      valueVerdict: verdict({
        state: 'no-value',
        eligible: false,
        reason: 'Model edge below the required margin',
      }),
    })
  );
  const text = container.textContent ?? '';

  assert.match(text, /No bet/);
  assert.match(text, /Model edge below the required margin/);
  assert.doesNotMatch(text, /Recommended/);
});

test('a short price shows how far it sits below break-even', async () => {
  const shortMarket = makeMarket('f-1x2-h', 1.7, '1X2', 'Home FC Win');
  const container = await render(
    model({
      valueVerdict: verdict({
        state: 'no-value',
        market: shortMarket,
        eligible: false,
        reason: 'Model edge below the required margin',
        reasons: [
          'Model edge below the required margin',
          'Expected value is not positive',
        ],
        numbers: {
          ...verdict().numbers,
          pModel: 57.3,
          pFair: 54.7,
          edgePts: 2.6,
          ev: -0.026,
          evStress: -0.037,
          fairOdds: 1.7452,
          impliedPct: 58.8,
          edgeVsPricePts: -1.5,
          fairBookOdds: 1.8282,
          priceVsBreakEvenPct: -2.6,
        },
      }),
    })
  );
  const text = container.textContent ?? '';

  assert.match(text, /Price 1\.70 is 2\.6% below the 1\.75 minimum odds/);
  assert.match(text, /Edge over the odds -1\.5 pts/);
  assert.match(text, /Model edge below the required margin/);
  assert.match(text, /More reasons \(1\)/);
  assert.match(text, /Expected value is not positive/);
});

test('adding a leg shows the ticket delta, not just the new combined EV', async () => {
  const container = await render(
    model({
      ticketImpact: {
        inTicket: false,
        legCount: 4,
        beforeEv: 0.064,
        beforeEvStress: 0.012,
        combinedEv: 0.091,
        combinedEvStress: 0.008,
        missingModelLegs: 0,
        correlations: [],
      },
    })
  );
  const text = container.textContent ?? '';

  assert.match(text, /Expected return \+6\.4% → \+9\.1%/);
  assert.match(text, /Change \+2\.7 points/);
  assert.match(text, /What this would do to your ticket/);
});

test('a market without a model probability is context only', async () => {
  const container = await render(
    model({
      valueVerdict: verdict({
        state: 'no-model',
        frameworkStatus: null,
        eligible: false,
        numbers: {
          ...verdict().numbers,
          pModel: null,
          pFair: null,
          edgePts: null,
          ev: null,
          evStress: null,
          fairOdds: null,
          confidence: null,
        },
      }),
    })
  );
  const text = container.textContent ?? '';

  assert.match(text, /No rating/);
  assert.match(text, /book price is shown for context/i);
  assert.doesNotMatch(text, /% our rating/);
});

test('an archived decision is labelled as replayed, not as a fresh bet', async () => {
  const container = await render(
    model({
      fixture: makeFixture({ id: 'f', status: 'Finished' }),
      valueVerdict: verdict({ state: 'settled' }),
    })
  );
  const text = container.textContent ?? '';

  assert.match(text, /Archived/);
  assert.match(text, /Archived snapshot/);
  assert.match(text, /Pre-match price · archived/);
  assert.doesNotMatch(text, /Price checked/);
});

test('a derived research note has no settlement chip', async () => {
  const container = await render(
    model({
      analystNote: 'Home form favours the favourite, but the price is short.',
      noteBand: 'Solid',
      // Derived notes deliberately carry no outcome.
      noteOutcome: null,
    })
  );
  const text = container.textContent ?? '';

  assert.match(text, /Research read/);
  assert.doesNotMatch(text, /Result:/);
});

test('the model advice is visible on the card without expanding the brief', async () => {
  const container = await render(
    model({
      fixture: makeFixture({
        id: 'f',
        status: 'Scheduled',
        markets: [],
        modelAdvice: 'Double Chance: Draw or Team B',
      }),
      analystNote: 'Provider read Solid line',
      noteBand: 'Solid',
      noteOutcome: 'Win',
    })
  );
  const text = container.textContent ?? '';

  assert.match(text, /Provider read/);
  assert.match(text, /Provider model favours/);
  assert.match(text, /Double Chance: Draw or Team B/);
  assert.match(text, /Result: Won/);
  assert.ok(
    (text.indexOf('Provider read') ?? -1) <
      text.indexOf('Provider model favours'),
    'the advice sits directly under the provider read line'
  );
});

test('a fixture without model advice shows no advice row', async () => {
  const container = await render(model());
  const text = container.textContent ?? '';

  assert.doesNotMatch(text, /Provider model favours/);
});

function adviceFixture(status: 'Finished' | 'Void') {
  return makeFixture({
    id: 'f',
    status,
    markets: [makeMarket('f-1x2-h', 1.9, '1X2', 'Home FC Win')],
    modelAdvice: 'Home FC Win',
  });
}

test('a settled model advice is qualified as won, lost or void', async () => {
  const won = await render(
    model({ fixture: adviceFixture('Finished'), modelAdviceOutcome: 'Win' })
  );
  assert.match(won.textContent ?? '', /Result: Won/);

  const lost = await render(
    model({ fixture: adviceFixture('Finished'), modelAdviceOutcome: 'Lost' })
  );
  assert.match(lost.textContent ?? '', /Result: Lost/);

  const voided = await render(
    model({ fixture: adviceFixture('Void'), modelAdviceOutcome: 'Void' })
  );
  assert.match(voided.textContent ?? '', /Result: Void/);
});

test('an unsettled match carries no result on the advice line', async () => {
  const container = await render(
    model({
      fixture: makeFixture({
        id: 'f',
        status: 'Live',
        markets: [],
        modelAdvice: 'Home FC Win',
      }),
      modelAdviceOutcome: null,
    })
  );
  const text = container.textContent ?? '';

  assert.match(text, /Provider model favours/);
  assert.doesNotMatch(text, /Result:/);
});

test('the advice line sits in a coloured box of its own', async () => {
  const container = await render(
    model({
      fixture: makeFixture({
        id: 'f',
        markets: [],
        modelAdvice: 'Home FC Win',
      }),
      modelAdviceOutcome: 'Win',
    })
  );

  const box = adviceBox(container, 'bg-emerald-50');
  assert.ok(box, 'a won advice line is boxed in green');
  assert.match(box?.textContent ?? '', /Provider model favours/);
  assert.match(box?.textContent ?? '', /Result: Won/);
});

function adviceBox(
  container: HTMLElement,
  tone: string
): HTMLElement | undefined {
  return [...container.querySelectorAll<HTMLElement>('div')].find(
    (el) =>
      el.classList.contains(tone) &&
      (el.textContent ?? '').includes('Provider model favours')
  );
}

test('an unsettled advice line keeps the model colour', async () => {
  const container = await render(
    model({
      fixture: makeFixture({
        id: 'f',
        status: 'Scheduled',
        markets: [],
        modelAdvice: 'Home FC Win',
      }),
      modelAdviceOutcome: null,
    })
  );

  const box = adviceBox(container, 'bg-sky-50');
  assert.ok(box, 'before kickoff the advice line wears the sky box');
  assert.doesNotMatch(box?.textContent ?? '', /Result:/);
});

test('a settled advice box takes the colour of its result', async () => {
  const won = await render(
    model({ fixture: adviceFixture('Finished'), modelAdviceOutcome: 'Win' })
  );
  assert.ok(adviceBox(won, 'bg-emerald-50'), 'a won advice line is green');

  const lost = await render(
    model({ fixture: adviceFixture('Finished'), modelAdviceOutcome: 'Lost' })
  );
  assert.ok(adviceBox(lost, 'bg-red-50'), 'a lost advice line is red');

  const voided = await render(
    model({ fixture: adviceFixture('Void'), modelAdviceOutcome: 'Void' })
  );
  assert.ok(adviceBox(voided, 'bg-amber-50'), 'a void advice line is amber');
});

test('a settled alternative outcome is shown with the alternative pick, not the main pick', async () => {
  const main = makeMarket('f-1x2-h', 1.5, '1X2', 'Home FC Win');
  const cover = makeMarket('f-ou-over', 1.22, 'Goals', 'Over 2.5 Goals');
  const container = await render(
    model({
      fixture: makeFixture({
        id: 'f',
        status: 'Finished',
        markets: [main, cover],
      }),
      angle: {
        market: main,
        probability: 55.4,
        confidence: 'Solid',
        note: 'Core selection.',
        cover,
        coverProbability: 72,
        shortestPrice: main,
        shortestPriceProbability: 55.4,
      },
      valueVerdict: verdict({ state: 'settled', market: main }),
      angleOutcome: 'Win',
      coverOutcome: 'Win',
    })
  );
  const text = container.textContent ?? '';

  assert.match(text, /More likely option/);
  assert.match(text, /A separate bet, not a hedge/);
  assert.doesNotMatch(text, /Pick:/);
  assert.doesNotMatch(text, /Alternative:/);

  const resultPositions = [...text.matchAll(/Result: Won/g)].map(
    (match) => match.index ?? -1
  );
  const altHeadingPos = text.indexOf('More likely option');
  assert.equal(
    resultPositions.length,
    2,
    'the main decision and the alternative each carry one result'
  );
  assert.ok(
    resultPositions[0] < altHeadingPos,
    'main pick outcome stays with the main decision'
  );
  assert.ok(
    altHeadingPos < resultPositions[1],
    'alternative outcome sits with the alternative pick'
  );
});

test('the provider tip is shown once when the read repeats it', async () => {
  const advice = 'Combo Double chance : Home FC or draw and -3.5 goals';
  const container = await render(
    model({
      fixture: makeFixture({ id: 'f', markets: [], modelAdvice: advice }),
      analystNote: advice,
      noteBand: 'Solid',
    })
  );
  const text = container.textContent ?? '';

  assert.equal(
    text.split('Research read').length - 1,
    1,
    'the read line is kept once'
  );
  assert.equal(
    text.split('Provider model favours').length - 1,
    0,
    'the duplicate model advice line is dropped'
  );
  assert.match(text, /Chance band Solid/);
});

test('a combination tip says every part must win', async () => {
  const container = await render(
    model({
      fixture: makeFixture({
        id: 'f',
        markets: [],
        modelAdvice: 'Combo Double chance : Home FC or draw and -3.5 goals',
      }),
    })
  );
  const text = container.textContent ?? '';

  assert.match(text, /Provider model favours/);
  assert.match(text, /Combination/);
});

test('a no-bet card says what was checked instead of presenting it as a pick', async () => {
  const container = await render(
    model({
      valueVerdict: verdict({
        state: 'no-value',
        eligible: false,
        reason: 'Our edge over the market is below the required margin',
      }),
    })
  );
  const text = container.textContent ?? '';

  assert.match(text, /No bet/);
  assert.ok(
    text.indexOf('We checked') >= 0 &&
      text.indexOf('We checked') < text.indexOf('Home FC Win'),
    'the checked market is introduced, never shown as the pick'
  );
  assert.doesNotMatch(text, /Recommended/);
});

test('the plain read is visible while the raw numbers sit behind a disclosure', async () => {
  const container = await render(model());
  const details = container.querySelector('details');

  assert.ok(details, 'expected the numbers disclosure');
  assert.equal(details.querySelector('summary')?.textContent, 'Show the numbers');
  assert.match(details.textContent ?? '', /our rating/);
  assert.match(
    container.textContent ?? '',
    /Price 1\.95 is 13\.1% above the 1\.72 minimum odds/,
    'the one-line read stays outside the disclosure'
  );
});
