import test from 'node:test';
import assert from 'node:assert/strict';
import type { MatchDetailPackage } from '../../types/matchDetail.ts';
import type { RefereeHistoryDetail } from '../../types/referee.ts';
import type { MatchVerdict } from '../../types/matchVerdict.ts';
import { installDomTestEnv } from '../../utils/domTestEnv.ts';

installDomTestEnv();

const { act, createElement: h } = await import('react');
const { createRoot } = await import('react-dom/client');
const { MatchDetailSections } = await import('./MatchDetailSections.tsx');

const verdict: MatchVerdict = {
  action: 'pass',
  label: 'Pass',
  score: 18,
  confidence: 0.2,
  headline: 'Pass: no model-backed edge',
  summary: 'No reliable edge clears the act/watch gates for this match.',
  reasons: [],
  risks: [{ code: 'NO_QUALIFIED_PICK', text: 'No market carries a qualified or review framework pick.', tone: 'bad' }],
  flags: [],
  topPick: null,
  signals: [],
  narrative: null,
  modelVersion: 'match-verdict-1.0',
  generatedAt: null,
};

const detail: MatchDetailPackage = {
  fixtureId: '1',
  context: {
    fixtureId: '1',
    homeTeam: 'Alpha',
    awayTeam: 'Beta',
    competition: 'League',
    country: 'England',
    round: 'Round 1',
    season: 2026,
    matchDate: '1 Dec 2026',
    matchDateIso: '2026-12-01',
    kickoffTime: '20:00',
    kickoffTimestamp: null,
    venue: 'Ground',
    referee: 'A. Ref',
    status: 'Finished',
    statusShort: 'FT',
    statusLong: 'Match Finished',
    elapsed: null,
    awaitingResult: false,
    score: { home: 2, away: 1, halftimeHome: 1, halftimeAway: 0 },
  },
  intelligence: null,
  goals: null,
  referee: {
    name: 'A. Ref',
    coverage: 'history',
    matches: 12,
    cardsPerMatch: 4.25,
    expectedCards: 4.25,
    rows: [],
    note: 'Cards per match from 12 archived matches.',
  },
  cards: null,
  odds: null,
  picks: [],
  verdict,
  provenance: {
    capturedAt: null,
    pricedAt: null,
    priceQuality: null,
    frameworkVersion: null,
    modelVersion: null,
    decisionSource: 'none',
    strategy: 'balanced',
    sections: {
      intelligence: { available: false, reason: 'none' },
      goals: {
        available: false,
        reason: 'No full-time goal markets are priced and no model projection exists.',
      },
      referee: { available: true },
      odds: { available: false, reason: 'none' },
      picks: { available: false, reason: 'none' },
      verdict: { available: true },
    },
  },
};

const history: RefereeHistoryDetail = {
  name: 'A. Ref',
  matches: 2,
  cardsPerMatch: 4,
  yellowPerMatch: 3.5,
  redPerMatch: 0.5,
  fixtures: [
    {
      fixtureId: '2',
      dateIso: '2026-12-01',
      referee: 'A. Ref',
      competition: 'League',
      homeTeam: 'Alpha',
      awayTeam: 'Beta',
      score: '1-0',
      yellow: 5,
      red: 0,
      cards: 5,
    },
    {
      fixtureId: '1',
      dateIso: '2026-11-01',
      referee: 'A. Ref',
      competition: 'Cup',
      homeTeam: 'Gamma',
      awayTeam: 'Delta',
      score: '2-2',
      yellow: 2,
      red: 1,
      cards: 3,
    },
  ],
};

async function render(element: ReturnType<typeof h>): Promise<HTMLElement> {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(element);
  });
  return container;
}

test('the referee name and averages render from the slate summary', async () => {
  const container = await render(h(MatchDetailSections, { detail }));

  const button = [...container.querySelectorAll('button')].find((b) => /^A\. Ref/.test(b.textContent?.trim() ?? ''));
  assert.match(button?.textContent ?? '', /^A\. Ref/);
  assert.equal(button?.getAttribute('aria-expanded'), 'false');
  const text = container.textContent ?? '';
  assert.match(text, /12 matches/);
  assert.match(text, /Cards \/ game 4\.3/);
  assert.match(text, /Expected cards 4\.3/);
});

test('the open panel lists every match behind the averages', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () =>
    new Response(JSON.stringify(history), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    })) as typeof fetch;

  try {
    const container = await render(h(MatchDetailSections, { detail }));
    const button = [...container.querySelectorAll('button')].find((b) => /^A\. Ref/.test(b.textContent?.trim() ?? ''));
    await act(async () => {
      button?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      await Promise.resolve();
    });
    await act(async () => {
      await Promise.resolve();
    });

    const text = container.textContent ?? '';
    assert.match(text, /2 match\(es\)/);
    assert.match(text, /4\.00 cards\/match/);
    assert.match(text, /Alpha v Beta/);
    assert.match(text, /Gamma v Delta/);
    assert.match(text, /5Y · 0R/);
    assert.match(text, /2Y · 1R/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('a card forecast renders even when no referee is named', async () => {
  const container = await render(
    h(MatchDetailSections, {
      detail: {
        ...detail,
        context: { ...detail.context, referee: null },
        referee: null,
        cards: {
          expectedCards: 4.6,
          source: 'competition',
          sampleSize: 140,
          dispersion: 0.15,
          rangeLow: 2,
          rangeHigh: 7,
          validated: false,
          lines: [
            { line: 3.5, over: 0.58, under: 0.42 },
            { line: 4.5, over: 0.36, under: 0.64 },
          ],
          note: 'No referee history yet: competition baseline.',
        },
      },
    })
  );

  const text = container.textContent ?? '';
  assert.match(text, /about 4\.6 expected/);
  assert.match(text, /Competition history · 140 matches/);
  assert.match(text, /usually 2–7/);
  assert.match(text, /Not yet validated/);
  assert.match(text, /has not named a referee/);

  const table = container.querySelector('table');
  assert.ok(table, 'expected the card-line matrix');
  const lineRow = [...table.querySelectorAll('tbody tr')]
    .map((tr) => [...tr.querySelectorAll('td')].map((td) => td.textContent?.trim()))
    .find((cells) => cells[0] === '3.5');
  assert.deepEqual(lineRow, ['3.5', '58%', '42%']);
});

test('every detail table header sorts its rows', async () => {
  const row = (
    marketId: string,
    selectionKey: string,
    label: string,
    odds: number
  ) => ({
    marketId,
    selectionKey,
    label,
    marketType: 'Goals' as const,
    odds,
    impliedPct: Math.round((1 / odds) * 1000) / 10,
    pFair: 0.71,
    pModel: 0.71,
    pUsed: 0.71,
    edgePts: 0.3,
    ev: 0.01,
    evStress: 0.005,
    confidence: 'Medium' as const,
    frameworkStatus: 'QUALIFIED' as const,
    reasonCodes: [],
    bookmaker: 'Book A',
    benchmarkBook: 'Book A',
    settlement: 'Pending' as const,
  });

  const container = await render(
    h(MatchDetailSections, {
      detail: {
        ...detail,
        referee: null,
        goals: {
          lambdaTotal: 2.4,
          distribution: [],
          rows: [
            row('m1', 'GOALS-O1.5', 'Over 1.5 goals', 1.33),
            row('m2', 'GOALS-U2.5', 'Under 2.5 goals', 2.08),
          ],
        },
      },
    })
  );

  const table = container.querySelector('table');
  assert.ok(table, 'expected the goals table');
  const headers = [...table.querySelectorAll('thead th')];
  assert.ok(headers.length > 0);
  assert.ok(
    headers.every((th) => th.querySelector('button') !== null),
    'every header is a sort control'
  );

  assert.equal(
    table.querySelector('tbody tr [data-market-label]')?.textContent,
    'Over 1.5 goals'
  );
  const priceButton = headers
    .find((th) => th.textContent?.includes('Price'))
    ?.querySelector('button');
  assert.ok(priceButton);
  await act(async () => {
    priceButton.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
  assert.equal(
    table.querySelector('tbody tr [data-market-label]')?.textContent,
    'Under 2.5 goals',
    'sorting by price puts the bigger price first'
  );
});

test('the odds table pairs model and book bars and reads the margin', async () => {
  const row = (
    marketId: string,
    selectionKey: string,
    label: string,
    odds: number,
    pModel: number,
    pFair: number,
    edgePts: number
  ) => ({
    marketId,
    selectionKey,
    label,
    marketType: '1X2' as const,
    odds,
    impliedPct: Math.round((1 / odds) * 1000) / 10,
    pFair,
    pModel,
    pUsed: pModel,
    edgePts,
    ev: 0.01,
    evStress: 0.005,
    confidence: 'Medium' as const,
    frameworkStatus: 'QUALIFIED' as const,
    reasonCodes: [],
    bookmaker: 'Book A',
    benchmarkBook: 'Book A',
    settlement: 'Pending' as const,
  });

  const container = await render(
    h(MatchDetailSections, {
      detail: {
        ...detail,
        referee: null,
        odds: {
          marginPct: 11.24,
          benchmarkBook: 'Book A',
          rows: [
            row('m1', '1X2-H', 'Home win', 1.6, 0.57, 0.56, 0.3),
            row('m2', 'BTTS-Y', 'Both teams to score', 1.73, 0.58, 0.54, 4.3),
            row('m3', '1X2-A', 'Away win', 4.33, 0.22, 0.21, 0.8),
          ],
        },
      },
    })
  );

  const text = container.textContent ?? '';
  assert.match(text, /Market board/);
  assert.match(text, /Book margin/);
  assert.match(text, /11\.24%/);
  assert.match(text, /Model \/ Market/);
  assert.match(text, /57\.0%\/56\.0%/);
  assert.match(text, /Medium/);
  assert.match(text, /\+1\.0%/);

  const order = [...container.querySelectorAll('tbody tr')].map(
    (tr) => tr.querySelector('[data-market-label]')?.textContent
  );
  assert.deepEqual(
    order,
    ['Both teams to score', 'Away win', 'Home win'],
    'rows open on the biggest edge'
  );

  assert.equal(
    container.querySelectorAll('[role="img"][aria-label^="Model probability"]')
      .length,
    3
  );
  assert.equal(
    container.querySelectorAll(
      '[role="img"][aria-label^="Market fair probability"]'
    ).length,
    3
  );
});

test('a played match scores every market row and tallies the system picks', async () => {
  const settled = (
    marketId: string,
    label: string,
    settlement: 'Win' | 'Lost' | 'Void' | 'Pending'
  ) => ({
    marketId,
    selectionKey: `GOALS-${marketId}`,
    label,
    marketType: 'Goals' as const,
    odds: 1.5,
    impliedPct: 66.7,
    pFair: 0.6,
    pModel: 0.65,
    pUsed: 0.65,
    edgePts: 5,
    ev: 0.1,
    evStress: 0.05,
    confidence: 'Low' as const,
    frameworkStatus: 'QUALIFIED' as const,
    reasonCodes: [],
    bookmaker: 'Book A',
    benchmarkBook: 'Book A',
    settlement,
  });

  const container = await render(
    h(MatchDetailSections, {
      detail: {
        ...detail,
        referee: null,
        goals: {
          lambdaTotal: 2.4,
          distribution: [],
          rows: [
            settled('m1', 'Over 1.5 goals', 'Win'),
            settled('m2', 'Under 2.5 goals', 'Lost'),
            settled('m3', 'Over 3.5 goals', 'Void'),
          ],
        },
        picks: [
          { ...settled('m1', 'Over 1.5 goals', 'Win'), featuredSource: 'angle' },
          { ...settled('m2', 'Under 2.5 goals', 'Lost'), featuredSource: null },
          { ...settled('m3', 'Over 3.5 goals', 'Void'), featuredSource: null },
          { ...settled('m4', 'Over 4.5 goals', 'Pending'), featuredSource: null },
        ],
      },
    })
  );

  const table = container.querySelector('table');
  assert.ok(table, 'expected the market board table');
  const headers = [...table.querySelectorAll('thead th')].map(
    (th) => th.textContent?.trim()
  );
  assert.ok(headers.includes('Result'), 'played rows carry a result column');
  assert.ok(
    headers.includes('Model / Market'),
    'the odds and goals tables are merged into one board'
  );
  assert.deepEqual(
    [...table.querySelectorAll('tbody tr')].map(
      (tr) => tr.lastElementChild?.textContent
    ),
    ['Won', 'Lost', 'Void', 'Pending']
  );

  const text = container.textContent ?? '';
  assert.match(text, /Model picks/);
  assert.doesNotMatch(text, /System picks/);
  assert.match(text, /1 won/);
  assert.match(text, /1 lost/);
  assert.match(text, /1 void/);
  assert.match(text, /1 pending/);
});

test('a scheduled match shows no result column and no pick tally', async () => {
  const container = await render(
    h(MatchDetailSections, {
      detail: {
        ...detail,
        referee: null,
        goals: {
          lambdaTotal: 2.4,
          distribution: [],
          rows: [
            {
              marketId: 'm1',
              selectionKey: 'GOALS-O1.5',
              label: 'Over 1.5 goals',
              marketType: 'Goals' as const,
              odds: 1.33,
              impliedPct: 75.2,
              pFair: 0.71,
              pModel: 0.71,
              pUsed: 0.71,
              edgePts: 0.3,
              ev: 0.01,
              evStress: 0.005,
              confidence: 'Medium' as const,
              frameworkStatus: 'QUALIFIED' as const,
              reasonCodes: [],
              bookmaker: 'Book A',
              benchmarkBook: 'Book A',
              settlement: 'Pending' as const,
            },
          ],
        },
      },
    })
  );

  const headers = [...container.querySelectorAll('thead th')].map(
    (th) => th.textContent?.trim()
  );
  assert.ok(!headers.includes('Result'));
  assert.equal(
    container.querySelector(
      '[aria-label="Model picks scored against the match result"]'
    ),
    null,
    'a scheduled match has no pick tally'
  );
  assert.match(
    container.textContent ?? '',
    /No model pick qualifies for this match/
  );
});

test('a missing goals card says why instead of vanishing', async () => {
  const container = await render(h(MatchDetailSections, { detail }));
  const text = container.textContent ?? '';
  assert.match(text, /Match read/);
  assert.match(text, /Total goals/);
  assert.match(
    text,
    /No full-time goal markets are priced and no model projection exists/
  );
});

test('the goals chart reads its lines as an over or under lean', async () => {
  const container = await render(
    h(MatchDetailSections, {
      detail: {
        ...detail,
        referee: null,
        goals: {
          lambdaTotal: 2.4,
          distribution: [
            { goals: 0, probability: 0.1, cumulative: 0.1 },
            { goals: 1, probability: 0.2, cumulative: 0.3 },
            { goals: 2, probability: 0.25, cumulative: 0.55 },
            { goals: 3, probability: 0.2, cumulative: 0.75 },
            { goals: 4, probability: 0.15, cumulative: 0.9 },
            { goals: 5, probability: 0.1, cumulative: 1 },
          ],
          rows: [],
        },
      },
    })
  );

  const text = container.textContent ?? '';
  // Over 1.5 = 70%, Over 2.5 = 45%: 2.5 is the line nearest a coin flip, so
  // the read leans Under there, and 2 goals is the likeliest total.
  assert.match(text, /Our read/);
  assert.match(text, /Under 2\.5 goals/);
  assert.match(text, /55\.0%/);
  assert.match(text, /Most likely total:\s*2 goals/);
  assert.match(text, /25\.0%/);
});

test('an open panel without history says so instead of inventing rows', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () =>
    new Response(
      JSON.stringify({
        name: 'A. Ref',
        matches: 0,
        cardsPerMatch: null,
        yellowPerMatch: null,
        redPerMatch: null,
        fixtures: [],
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    )) as typeof fetch;

  try {
    const container = await render(h(MatchDetailSections, { detail }));
    const button = [...container.querySelectorAll('button')].find((b) => /^A\. Ref/.test(b.textContent?.trim() ?? ''));
    await act(async () => {
      button?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      await Promise.resolve();
    });
    await act(async () => {
      await Promise.resolve();
    });

    assert.match(
      container.textContent ?? '',
      /No archived matches for this referee yet/
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('the decision summary leads with model picks, EV and confidence', async () => {
  const container = await render(
    h(MatchDetailSections, {
      detail: {
        ...detail,
        referee: null,
        picks: [
          {
            marketId: 'm1',
            selectionKey: '1X2-H',
            label: 'Home win',
            marketType: '1X2',
            odds: 1.8,
            impliedPct: 55.6,
            pFair: 0.5,
            pModel: 0.6,
            pUsed: 0.6,
            edgePts: 5,
            ev: 0.08,
            evStress: 0.04,
            confidence: 'High',
            frameworkStatus: 'QUALIFIED',
            reasonCodes: [],
            bookmaker: 'Book A',
            benchmarkBook: 'Book A',
            settlement: 'Win',
            featuredSource: 'angle',
          },
          {
            marketId: 'm2',
            selectionKey: 'GOALS-O2.5',
            label: 'Over 2.5 goals',
            marketType: 'Goals',
            odds: 2,
            impliedPct: 50,
            pFair: 0.46,
            pModel: 0.48,
            pUsed: 0.48,
            edgePts: 2,
            ev: -0.04,
            evStress: -0.05,
            confidence: 'Low',
            frameworkStatus: 'CONDITIONAL_REVIEW',
            reasonCodes: [],
            bookmaker: 'Book A',
            benchmarkBook: 'Book A',
            settlement: 'Pending',
            featuredSource: null,
          },
        ],
      },
    })
  );

  const summary = container.querySelector('[aria-label="Decision summary"]');
  assert.ok(summary, 'expected a decision summary');
  const text = summary.textContent ?? '';
  assert.match(text, /Model picks/);
  assert.match(text, /Home win/);
  assert.match(text, /Price 1\.80/);
  assert.match(text, /Model 60\.0%/);
  assert.match(text, /Edge \+5\.0/);
  assert.match(text, /EV \+8\.0%/);
  assert.match(text, /Confidence High/);
  assert.match(text, /Won/);
  assert.match(text, /1 won/);
  assert.match(text, /1 pending/);
  assert.equal(summary.querySelectorAll('li').length, 2);

  const sections = [...container.querySelectorAll('section')];
  const verdictIndex = sections.findIndex(
    (section) => section.getAttribute('aria-label') === 'AI verdict'
  );
  const decisionIndex = sections.indexOf(summary as HTMLElement);
  const matchReadIndex = sections.findIndex(
    (section) => section.querySelector('h3')?.textContent === 'Match read'
  );
  const boardIndex = sections.findIndex(
    (section) => section.getAttribute('aria-label') === 'Market board'
  );
  assert.ok(verdictIndex >= 0, 'verdict section is present');
  assert.ok(
    verdictIndex < decisionIndex && decisionIndex < matchReadIndex && matchReadIndex < boardIndex,
    'verdict comes before decision, which comes before evidence, then the market board'
  );
});

test('hidden goal lines are left out of the model pick tally and board', async () => {
  const visiblePick = {
    marketId: 'm1',
    selectionKey: 'GOALS-O1.5',
    label: 'Over 1.5 goals',
    marketType: 'Goals' as const,
    odds: 1.5,
    impliedPct: 66.7,
    pFair: 0.6,
    pModel: 0.65,
    pUsed: 0.65,
    edgePts: 5,
    ev: 0.1,
    evStress: 0.05,
    confidence: 'Low' as const,
    frameworkStatus: 'QUALIFIED' as const,
    reasonCodes: [],
    bookmaker: 'Book A',
    benchmarkBook: 'Book A',
    settlement: 'Win' as const,
    featuredSource: null,
  };
  const hiddenPick = {
    ...visiblePick,
    marketId: 'm2',
    selectionKey: 'GOALS-O2.25',
    label: 'Over 2.25 goals',
  };

  const container = await render(
    h(MatchDetailSections, {
      detail: {
        ...detail,
        referee: null,
        picks: [visiblePick, hiddenPick],
      },
    })
  );

  const summary = container.querySelector('[aria-label="Decision summary"]');
  assert.ok(summary);
  assert.match(summary.textContent ?? '', /1 won/);
  assert.doesNotMatch(summary.textContent ?? '', /2 won/);
  assert.doesNotMatch(summary.textContent ?? '', /Over 2\.25 goals/);

  const board = container.querySelector('[aria-label="Market board"]');
  assert.ok(board);
  assert.equal(board.querySelectorAll('tbody tr').length, 1);
  assert.doesNotMatch(board.textContent ?? '', /Over 2\.25 goals/);
});

test('the AI verdict shows action, top pick and downgrade flags', async () => {
  const container = await render(
    h(MatchDetailSections, {
      detail: {
        ...detail,
        picks: [
          {
            marketId: 'm1',
            selectionKey: '1X2-H',
            label: 'Home win',
            marketType: '1X2',
            odds: 1.9,
            impliedPct: 52.6,
            pFair: 0.5,
            pModel: 0.58,
            pUsed: 0.58,
            edgePts: 8,
            ev: 0.1,
            evStress: 0.05,
            confidence: 'Medium',
            frameworkStatus: 'QUALIFIED',
            reasonCodes: [],
            bookmaker: 'Book A',
            benchmarkBook: 'Book A',
            settlement: 'Pending',
            featuredSource: 'angle',
          },
        ],
        verdict: {
          action: 'watch',
          label: 'Watch',
          score: 52,
          confidence: 0.45,
          headline: 'Watch: Home win',
          summary: 'There is a signal but evidence is incomplete.',
          reasons: [{ code: 'QUALIFIED', text: 'Top selection qualified by framework: Home win.', tone: 'good' }],
          risks: [{ code: 'OLD_PRICE', text: 'Price capture is 180 minutes old.', tone: 'warn' }],
          flags: [{
            code: 'OLD_PRICE',
            label: 'Old price',
            detail: 'Price capture is 180 minutes old.',
            severity: 'warn',
            blocksAction: false,
            source: 'fixture.pricedAt',
            observedAt: '2026-12-01T10:00:00.000Z',
          }],
          topPick: {
            marketId: 'm1',
            selectionKey: '1X2-H',
            label: 'Home win',
            marketType: '1X2',
            odds: 1.9,
            edgePts: 8,
            ev: 0.1,
            evStress: 0.05,
            pModel: 0.58,
            pFair: 0.5,
            confidence: 'Medium',
            frameworkStatus: 'QUALIFIED',
            reasonCodes: [],
          },
          signals: [],
          narrative: null,
          modelVersion: 'match-verdict-1.0',
          generatedAt: null,
        },
      },
    })
  );

  const verdict = container.querySelector('[aria-label="AI verdict"]');
  assert.ok(verdict, 'expected an AI verdict section');
  const text = verdict.textContent ?? '';
  assert.match(text, /Watch/);
  assert.match(text, /Home win/);
  assert.match(text, /52/);
  assert.match(text, /Old price/);
  assert.match(text, /Top selection qualified/);
});

test('the merged market board filters to model picks and goals', async () => {
  const priced = (
    marketId: string,
    selectionKey: string,
    label: string,
    marketType: '1X2' | 'Goals' | 'BTTS',
    frameworkStatus: 'QUALIFIED' | 'SCREEN_ONLY' | 'REJECTED'
  ) => ({
    marketId,
    selectionKey,
    label,
    marketType,
    odds: 1.8,
    impliedPct: 55.6,
    pFair: 0.5,
    pModel: 0.55,
    pUsed: 0.55,
    edgePts: 5,
    ev: 0.05,
    evStress: 0.02,
    confidence: 'Medium' as const,
    frameworkStatus,
    reasonCodes: [],
    bookmaker: 'Book A',
    benchmarkBook: 'Book A',
    settlement: 'Pending' as const,
  });
  const home = priced('m1', '1X2-H', 'Home win', '1X2', 'QUALIFIED');
  const goal = priced('m2', 'GOALS-O1.5', 'Over 1.5 goals', 'Goals', 'SCREEN_ONLY');
  const btts = priced('m3', 'BTTS-YES', 'Both teams to score', 'BTTS', 'REJECTED');

  const container = await render(
    h(MatchDetailSections, {
      detail: {
        ...detail,
        referee: null,
        odds: { marginPct: null, benchmarkBook: null, rows: [home, btts] },
        goals: { lambdaTotal: 2.4, distribution: [], rows: [goal] },
        picks: [{ ...home, featuredSource: null }],
      },
    })
  );

  const board = container.querySelector('[aria-label="Market board"]');
  assert.ok(board);
  assert.equal(board.querySelectorAll('tbody tr').length, 3);

  const filterButton = (prefix: string): HTMLButtonElement => {
    const button = [...board.querySelectorAll('button')].find((candidate) =>
      candidate.textContent?.startsWith(prefix)
    );
    assert.ok(button, `expected a ${prefix} filter`);
    return button as HTMLButtonElement;
  };

  await act(async () => {
    filterButton('Goals').click();
  });
  assert.deepEqual(
    [...board.querySelectorAll('[data-market-label]')].map(
      (node) => node.textContent
    ),
    ['Over 1.5 goals']
  );

  await act(async () => {
    filterButton('Model picks').click();
  });
  assert.deepEqual(
    [...board.querySelectorAll('[data-market-label]')].map(
      (node) => node.textContent
    ),
    ['Home win']
  );

  await act(async () => {
    filterButton('BTTS').click();
  });
  assert.deepEqual(
    [...board.querySelectorAll('[data-market-label]')].map(
      (node) => node.textContent
    ),
    ['Both teams to score']
  );
  assert.equal(
    board.querySelectorAll('tbody tr').length,
    1
  );
  assert.ok(btts.label);
});
