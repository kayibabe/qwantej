import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Fixture } from '../../src/types/fixtures.ts';
import type { RulebookScreenResponse } from '../../src/types/analytics.ts';
import type {
  ResearchCandidate,
  ResearchMarketFamily,
  ShadowSummary,
  SurfaceTruth,
} from '../../src/types/rulebookResearch.ts';
import {
  applyAgentsToCandidates,
  applyMarketContextToCandidate,
  buildPreregistration,
  buildPromotionReadiness,
  buildResearchCandidates,
  classifyMarketFamily,
  clusterBootstrapRoi,
  computeClvPct,
  computePriceShoppingPct,
  emptyShadowBucketStats,
  evaluateCandidateAgents,
  summarizeCandidates,
  summarizePriceShopping,
} from './rulebookResearch.ts';
import {
  PromotionGateError,
  readShadowSummary,
  recordPromotionReview,
  saveShadowSnapshot,
  verifyAuditChain,
} from './rulebookResearchStore.ts';

function candidate(overrides: Partial<ResearchCandidate> = {}): ResearchCandidate {
  return {
    key: 'f1:GOALS-O1.5',
    fixtureId: 'f1',
    homeTeam: 'Home',
    awayTeam: 'Away',
    competition: 'Premier League',
    matchDate: '2027-01-02',
    kickoffTime: '15:00',
    kickoffTimestamp: null,
    score: null,
    sources: ['Daily stats screen'],
    selectionKey: 'GOALS-O1.5',
    selectionLabel: 'Over 1.5 Goals',
    marketType: 'Goals',
    marketFamily: 'goals-ft',
    marketId: null,
    bookmaker: null,
    odds: 1.2,
    bestAvailableOdds: 1.2,
    bestAvailableBookmaker: null,
    priceShoppingPct: 0,
    closingOdds: null,
    closingPricedAt: null,
    clvPct: null,
    status: 'Pending',
    payoutPerUnit: null,
    resultDetail: '',
    ruleId: 'RB-O15',
    ruleVersion: 'test',
    histHit: 86,
    histPicks: 400,
    histAvgOdds: 1.2,
    histRoi: 3,
    breakEvenHitRate: 83.3,
    edgePts: 2.7,
    xgHome: 1.6,
    xgAway: 1.2,
    totalXg: 2.8,
    minXg: 1.2,
    xgGap: 0.4,
    fwStatus: null,
    fwConfidence: null,
    fwEdge: null,
    fwEv: null,
    verdict: 'watch',
    agentAssessments: [],
    vetoReasons: [],
    warnings: [],
    ...overrides,
  };
}

function emptyShadow(): ShadowSummary {
  const families = Object.fromEntries(
    (['goals-ft', 'goals-2h', 'double-chance', 'other'] as ResearchMarketFamily[]).map((f) => [
      f,
      emptyShadowBucketStats(`shadow:${f}`, `Shadow ${f}`),
    ])
  ) as ShadowSummary['families'];
  return {
    dates: [],
    snapshotCount: 0,
    latestRecordedAt: null,
    buckets: emptyShadowBucketStats(),
    families,
    priceShopping: { samples: 0, avgGapPct: null, atBestPct: null },
    audit: {
      eventCount: 0,
      snapshotEvents: 0,
      decisionEvents: 0,
      chainValid: true,
      latest: [],
    },
  };
}

function truth(overrides: Partial<SurfaceTruth> = {}): SurfaceTruth {
  return {
    key: 'x',
    label: 'x',
    picks: 0,
    settled: 0,
    wins: 0,
    losses: 0,
    voids: 0,
    pending: 0,
    hitRate: null,
    avgOdds: null,
    breakEvenHitRate: null,
    edgeGapPts: null,
    roi: null,
    pnl: 0,
    clvSamples: 0,
    avgClvPct: null,
    roiCi95: null,
    verdict: 'no-sample',
    ...overrides,
  };
}

test('summarizeCandidates excludes voids, splits half results and uses risked stake', () => {
  const surface = summarizeCandidates(
    [
      { status: 'Win', odds: 1.5, payoutPerUnit: 1.5 },
      { status: 'Lost', odds: 2, payoutPerUnit: 0 },
      { status: 'Half Win', odds: 2, payoutPerUnit: 1 },
      { status: 'Void', odds: 1.8, payoutPerUnit: 0 },
      { status: 'Pending', odds: 1.4, payoutPerUnit: null },
    ],
    'test',
    'Test surface'
  );
  assert.equal(surface.picks, 5);
  assert.equal(surface.settled, 3);
  assert.equal(surface.wins, 2);
  assert.equal(surface.losses, 1);
  assert.equal(surface.voids, 1);
  assert.equal(surface.pending, 1);
  assert.equal(surface.pnl, 0);
  assert.equal(surface.roi, 0);
  assert.equal(surface.hitRate, 66.7);
  assert.equal(surface.avgOdds, 1.83);
  assert.equal(surface.breakEvenHitRate, 54.5);
  assert.equal(surface.edgeGapPts, 12.1);
  assert.equal(surface.clvSamples, 0);
  assert.equal(surface.avgClvPct, null);
});

test('summarizeCandidates reports closing-line value alongside ROI', () => {
  const surface = summarizeCandidates(
    [
      { status: 'Win', odds: 2.2, payoutPerUnit: 2.2, closingOdds: 2 },
      { status: 'Lost', odds: 1.8, payoutPerUnit: 0, closingOdds: 1.8 },
      { status: 'Pending', odds: 2, payoutPerUnit: null, closingOdds: 1.6 },
      { status: 'Lost', odds: 2, payoutPerUnit: 0, closingOdds: null },
    ],
    'clv',
    'CLV surface'
  );
  assert.equal(surface.clvSamples, 3);
  assert.equal(surface.avgClvPct, 11.67);
  assert.equal(computeClvPct(2, 1.6), 25);
  assert.equal(computeClvPct(1.6, 2), -20);
  assert.equal(computeClvPct(1.6, null), null);
});

test('pricing agent uses the current price break-even, not the rule historical odds', () => {
  const pass = evaluateCandidateAgents(candidate(), { fixedRulesSettled: 0, fixedRulesRoi: null });
  assert.equal(pass.verdict, 'approve');
  assert.equal(pass.vetoReasons.length, 0);

  const negative = evaluateCandidateAgents(
    candidate({ histHit: 81 }),
    { fixedRulesSettled: 0, fixedRulesRoi: null }
  );
  assert.equal(negative.verdict, 'veto');
  assert.ok(negative.assessments.find((item) => item.agent === 'pricing')?.issues.some((issue) => issue.code === 'NEGATIVE_EDGE'));

  const thin = evaluateCandidateAgents(
    candidate({ histHit: 84 }),
    { fixedRulesSettled: 0, fixedRulesRoi: null }
  );
  assert.equal(thin.verdict, 'watch');
});

test('data-quality agent only requires xG for rules that need it', () => {
  const noXgRule = evaluateCandidateAgents(
    candidate({
      selectionKey: 'GOALS-U3.5',
      ruleId: 'RB-U35',
      selectionLabel: 'Under 3.5 Goals',
      totalXg: null,
      minXg: null,
      xgGap: null,
      xgHome: null,
      xgAway: null,
    }),
    { fixedRulesSettled: 0, fixedRulesRoi: null }
  );
  assert.equal(noXgRule.verdict, 'approve');

  const xgRule = evaluateCandidateAgents(
    candidate({ totalXg: null, minXg: null, xgGap: null }),
    { fixedRulesSettled: 0, fixedRulesRoi: null }
  );
  assert.equal(xgRule.verdict, 'veto');
  assert.ok(xgRule.vetoReasons.some((reason) => reason.includes('xG context is missing')));
});

test('research candidates merge Fixed rules and Daily stats by fixture and selection', () => {
  const rulebook = {
    dateIso: '2027-01-02',
    study: { firstDateIso: null, lastDateIso: null, sampleDates: 0, samplePicks: 0 },
    matches: [
      {
        fixtureId: 'f1',
        homeTeam: 'Home',
        awayTeam: 'Away',
        competition: 'Premier League',
        country: 'England',
        matchDate: '2027-01-02',
        kickoffTime: '15:00',
        kickoffTimestamp: 1,
        status: 'Scheduled',
        score: null,
        picks: [
          {
            fixtureId: 'f1',
            marketId: 'm1',
            marketLabel: 'Over 1.5 Goals',
            selectionKey: 'GOALS-O1.5',
            selectionLabel: 'Over 1.5 Goals',
            marketType: 'Goals',
            odds: 1.2,
            ruleId: 'RB-O15',
            ruleVersion: 'test',
            historicalHitRate: 86,
            historicalPicks: 400,
            historicalAvgOdds: 1.2,
            historicalRoi: 3,
            breakEvenHitRate: 83.3,
            ruleMinOdds: 1.15,
            ruleMaxOdds: 1.2,
            status: 'Pending',
            resultDetail: '',
            payoutPerUnit: null,
            context: { xgHome: 1.6, xgAway: 1.2, totalXg: 2.8, minXg: 1.2, xgGap: 0.4 },
          },
        ],
      },
    ],
  } as unknown as RulebookScreenResponse;

  const lockedDay = {
    legs: [
      {
        dateIso: '2027-01-02',
        fixtureId: 'f1',
        homeTeam: 'Home',
        awayTeam: 'Away',
        competition: 'Premier League',
        kickoffTime: '15:00',
        marketLabel: 'Over 1.5 Goals' as const,
        selectionKey: 'GOALS-O1.5',
        odds: 1.2,
        bookmaker: 'Book',
        xgHome: 1.6,
        xgAway: 1.2,
        totalXg: 2.8,
        minXg: 1.2,
        xgGap: 0.4,
        ruleVersion: 'test',
        settled: false,
        won: null,
        score: null,
        totalGoals: null,
        fwStatus: 'QUALIFIED',
        fwConfidence: 'High',
        fwEdge: 0.05,
        fwEv: 0.08,
        fwReasons: [],
      },
    ],
  };

  const merged = buildResearchCandidates(rulebook, lockedDay);
  assert.equal(merged.length, 1);
  assert.deepEqual(merged[0].sources, ['Fixed rules', 'Daily stats screen']);
  assert.equal(merged[0].odds, 1.2);
  assert.equal(merged[0].marketId, 'm1');
  assert.equal(merged[0].marketFamily, 'goals-ft');
  assert.equal(merged[0].breakEvenHitRate, 83.3);
  assert.equal(merged[0].edgePts, 2.7);

  const evaluated = applyAgentsToCandidates(merged, { fixedRulesSettled: 600, fixedRulesRoi: 2 });
  assert.equal(evaluated.candidates[0].verdict, 'approve');
});

test('market family classification separates full-time, second-half and double-chance', () => {
  assert.equal(classifyMarketFamily({ selectionKey: 'GOALS-O1.5', selectionLabel: 'Over 1.5 Goals', marketType: 'Goals' }), 'goals-ft');
  assert.equal(classifyMarketFamily({ selectionKey: 'GOALS-2H-O0.5', selectionLabel: '2nd Half Over 0.5 Goals', marketType: 'Goals' }), 'goals-2h');
  assert.equal(classifyMarketFamily({ selectionKey: 'DC-12', selectionLabel: '12 (Home or Away)', marketType: 'Double Chance' }), 'double-chance');
  assert.equal(classifyMarketFamily({ selectionKey: 'BTTS-YES', selectionLabel: 'Both Teams To Score', marketType: 'BTTS' as never }), 'other');
});

test('market context records best-available price and closing-line value', () => {
  const fixture = {
    id: 'f1',
    homeTeam: 'Home',
    awayTeam: 'Away',
    competition: 'Premier League',
    country: 'England',
    matchDate: '2 Jan 2027',
    matchDateIso: '2027-01-02',
    kickoffTime: '15:00',
    status: 'Scheduled',
    venue: 'Ground',
    formHome: '',
    formAway: '',
    tacticalSummary: '',
    recommendedPickId: '',
    hasLiveOdds: true,
    markets: [],
    allMarkets: [
      {
        id: 'f1-goals-o15',
        marketType: 'Goals',
        label: 'Over 1.5 Goals',
        odds: 1.35,
        impliedProbability: 74.1,
        rationale: '',
        bookmaker: 'Book B',
      },
    ],
  } as unknown as Fixture;
  const quotes = new Map([
    ['f1:f1-goals-o15', { closingOdds: 1.5, closingPricedAt: '2027-01-02T14:50:00.000Z' }],
  ]);
  const enriched = applyMarketContextToCandidate(
    candidate({ odds: 1.2, marketId: null, marketFamily: 'other', bookmaker: null }),
    fixture,
    quotes
  );
  assert.equal(enriched.marketFamily, 'goals-ft');
  assert.equal(enriched.marketId, 'f1-goals-o15');
  assert.equal(enriched.bookmaker, 'Book B');
  assert.equal(enriched.bestAvailableOdds, 1.35);
  assert.equal(enriched.bestAvailableBookmaker, 'Book B');
  assert.equal(enriched.priceShoppingPct, 12.5);
  assert.equal(enriched.closingOdds, 1.5);
  assert.equal(enriched.closingPricedAt, '2027-01-02T14:50:00.000Z');
  assert.equal(enriched.clvPct, -20);

  assert.equal(computePriceShoppingPct(1.2, 1.35), 12.5);
  assert.equal(computePriceShoppingPct(1.35, 1.35), 0);
  const shopping = summarizePriceShopping([
    { odds: 1.35, bestAvailableOdds: 1.35, priceShoppingPct: 0 },
    { odds: 1.2, bestAvailableOdds: 1.35, priceShoppingPct: 12.5 },
    { odds: 1.2, bestAvailableOdds: null, priceShoppingPct: null },
  ]);
  assert.equal(shopping.samples, 2);
  assert.equal(shopping.avgGapPct, 6.25);
  assert.equal(shopping.atBestPct, 50);
});

test('cluster bootstrap ROI is deterministic and widens with noisy day clusters', () => {
  const stable = clusterBootstrapRoi([
    { key: 'd1', stake: 1, pnl: 0.2 },
    { key: 'd2', stake: 1, pnl: 0.3 },
    { key: 'd3', stake: 1, pnl: 0.25 },
  ]);
  assert.ok(stable);
  assert.equal(stable.clusters, 3);
  assert.equal(stable.iterations, 2000);
  assert.equal(stable.confidence, 0.95);
  assert.ok(stable.lowPct > 0);
  assert.deepEqual(
    clusterBootstrapRoi([
      { key: 'd1', stake: 1, pnl: 0.2 },
      { key: 'd2', stake: 1, pnl: 0.3 },
      { key: 'd3', stake: 1, pnl: 0.25 },
    ]),
    stable
  );

  const noisy = clusterBootstrapRoi([
    { key: 'd1', stake: 1, pnl: 5 },
    { key: 'd2', stake: 1, pnl: -4 },
  ]);
  assert.ok(noisy);
  assert.ok(noisy.lowPct < 0);
  assert.ok(noisy.highPct > 0);
  assert.equal(clusterBootstrapRoi([{ key: 'd1', stake: 1, pnl: 1 }]), null);
  assert.equal(clusterBootstrapRoi([{ key: 'd1', stake: 0, pnl: 0 }]), null);
});

test('promotion readiness stays pending until every active family passes', () => {
  const empty = emptyShadow();
  const pending = buildPromotionReadiness(empty);
  assert.equal(pending.ready, false);
  assert.equal(pending.criteria.primaryMetric, 'approved-roi-ci95-low');
  assert.equal(pending.families.length, 4);
  assert.equal(pending.criteria.families['goals-2h'].minSettled, 150);

  const prereg = buildPreregistration();
  assert.equal(prereg.status, 'pre-registered');
  assert.equal(prereg.primaryMetric.id, 'approved-roi-ci95-low');
  assert.equal(prereg.sampleRule.minSnapshotDates, 14);
  assert.equal(prereg.sampleRule.familyMinSettled['goals-ft'], 100);
  assert.equal(prereg.sampleRule.familyMinSettled.other, 200);
});

test('family thresholds gate promotion on CI, CLV and baseline', () => {
  const shadow = emptyShadow();
  shadow.dates = Array.from({ length: 14 }, (_, index) => `2027-01-${String(index + 1).padStart(2, '0')}`);
  shadow.snapshotCount = 14;
  shadow.latestRecordedAt = '2027-01-14T20:00:00.000Z';
  const passing = truth({
    picks: 120,
    settled: 120,
    wins: 80,
    losses: 40,
    hitRate: 66.7,
    avgOdds: 1.5,
    breakEvenHitRate: 66.7,
    edgeGapPts: 2.5,
    roi: 3,
    pnl: 3.6,
    clvSamples: 60,
    avgClvPct: 1.2,
    roiCi95: {
      lowPct: 0.4,
      highPct: 5.2,
      confidence: 0.95,
      iterations: 2000,
      clusters: 30,
      seed: 20270102,
    },
    verdict: 'positive',
  });
  const baseline = truth({
    picks: 150,
    settled: 140,
    wins: 84,
    losses: 56,
    roi: 1.2,
    pnl: 1.68,
    verdict: 'positive',
  });
  shadow.families['goals-ft'] = {
    approve: passing,
    watch: truth({ picks: 20, settled: 10 }),
    veto: truth({ picks: 10, settled: 10 }),
    all: baseline,
  };
  shadow.buckets = {
    approve: passing,
    watch: truth({ picks: 20, settled: 10 }),
    veto: truth({ picks: 10, settled: 10 }),
    all: baseline,
  };
  const ready = buildPromotionReadiness(shadow);
  assert.equal(ready.ready, true);
  const goalsFt = ready.families.find((item) => item.family === 'goals-ft');
  assert.ok(goalsFt);
  assert.equal(goalsFt.ready, true);
  assert.equal(goalsFt.checks.every((check) => check.status === 'pass'), true);
  const goals2h = ready.families.find((item) => item.family === 'goals-2h');
  assert.ok(goals2h);
  assert.equal(goals2h.ready, false);

  const failing = {
    ...shadow,
    families: {
      ...shadow.families,
      'goals-ft': {
        ...shadow.families['goals-ft'],
        approve: {
          ...passing,
          roiCi95: { ...passing.roiCi95!, lowPct: -0.1 },
        },
      },
    },
  };
  const failed = buildPromotionReadiness(failing);
  assert.equal(failed.ready, false);
  const failedFamily = failed.families.find((item) => item.family === 'goals-ft');
  assert.ok(failedFamily);
  assert.equal(failedFamily.ready, false);
  assert.equal(
    failedFamily.checks.find((check) => check.id === 'primary-metric')?.status,
    'fail'
  );

  const lowClv = {
    ...shadow,
    families: {
      ...shadow.families,
      'goals-ft': {
        ...shadow.families['goals-ft'],
        approve: { ...passing, clvSamples: 49, avgClvPct: -0.4 },
      },
    },
  };
  const lowClvFamily = buildPromotionReadiness(lowClv).families.find(
    (item) => item.family === 'goals-ft'
  );
  assert.equal(lowClvFamily?.checks.find((check) => check.id === 'approved-clv')?.status, 'pending');
});

test('shadow snapshots upsert by date and grade settled candidates', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'qwantej-shadow-'));
  const previous = process.env.QWANTEJ_RULEBOOK_RESEARCH_DIR;
  process.env.QWANTEJ_RULEBOOK_RESEARCH_DIR = dir;
  try {
    const report = {
      dateIso: '2099-01-01',
      candidates: [
        candidate({
          verdict: 'approve',
          status: 'Win',
          odds: 2,
          payoutPerUnit: 2,
        }),
      ],
    } as unknown as Parameters<typeof saveShadowSnapshot>[0];

    const first = await saveShadowSnapshot(report);
    assert.equal(first.snapshotCount, 1);
    assert.deepEqual(first.dates, ['2099-01-01']);
    assert.equal(first.buckets.approve.settled, 1);
    assert.equal(first.buckets.approve.roi, 100);
    assert.equal(first.families['goals-ft'].approve.settled, 1);
    assert.equal(first.priceShopping.samples, 1);
    assert.equal(first.audit.eventCount, 1);
    assert.equal(first.audit.chainValid, true);

    const saved = JSON.parse(
      await fs.readFile(path.join(dir, '2099-01-01.json'), 'utf8')
    ) as { schemaVersion: string; contentHash?: string; preregistrationId?: string };
    assert.equal(saved.schemaVersion, '1.1');
    assert.ok(saved.contentHash && saved.contentHash.length === 64);
    assert.ok(saved.preregistrationId);

    const updated = await saveShadowSnapshot({
      ...report,
      candidates: [
        candidate({
          verdict: 'watch',
          status: 'Lost',
          odds: 2,
          payoutPerUnit: 0,
        }),
        candidate({
          key: 'f1:GOALS-U4.5',
          selectionKey: 'GOALS-U4.5',
          verdict: 'approve',
          status: 'Win',
          odds: 1.5,
          payoutPerUnit: 1.5,
        }),
      ],
    });
    assert.equal(updated.snapshotCount, 1);
    assert.equal(updated.buckets.approve.settled, 1);
    assert.equal(updated.buckets.watch.settled, 1);
    assert.equal(updated.buckets.all.settled, 2);
    assert.equal(updated.audit.eventCount, 2);
    assert.equal(updated.audit.snapshotEvents, 2);

    const reread = await readShadowSummary();
    assert.equal(reread.buckets.all.settled, 2);
  } finally {
    if (previous === undefined) delete process.env.QWANTEJ_RULEBOOK_RESEARCH_DIR;
    else process.env.QWANTEJ_RULEBOOK_RESEARCH_DIR = previous;
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('legacy schema 1.0 snapshots stay readable with normalized new fields', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'qwantej-shadow-legacy-'));
  const previous = process.env.QWANTEJ_RULEBOOK_RESEARCH_DIR;
  process.env.QWANTEJ_RULEBOOK_RESEARCH_DIR = dir;
  try {
    const legacy = {
      schemaVersion: '1.0',
      dateIso: '2099-01-03',
      recordedAt: '2099-01-03T10:00:00.000Z',
      candidates: [
        {
          key: 'f9:GOALS-O1.5',
          fixtureId: 'f9',
          homeTeam: 'Legacy Home',
          awayTeam: 'Legacy Away',
          competition: 'League',
          matchDate: '2099-01-03',
          kickoffTime: '15:00',
          kickoffTimestamp: null,
          score: '2-0',
          sources: ['Daily stats screen'],
          selectionKey: 'GOALS-O1.5',
          selectionLabel: 'Over 1.5 Goals',
          marketType: 'Goals',
          odds: 1.5,
          status: 'Win',
          payoutPerUnit: 1.5,
          resultDetail: 'FT 2-0',
          ruleId: 'RB-O15',
          ruleVersion: 'old',
          histHit: 86,
          histPicks: 400,
          histAvgOdds: 1.2,
          histRoi: 3,
          breakEvenHitRate: 66.7,
          edgePts: 19.3,
          xgHome: 1.4,
          xgAway: 1.1,
          totalXg: 2.5,
          minXg: 1.1,
          xgGap: 0.3,
          fwStatus: null,
          fwConfidence: null,
          fwEdge: null,
          fwEv: null,
          verdict: 'approve',
          agentAssessments: [],
          vetoReasons: [],
          warnings: [],
        },
      ],
    };
    await fs.writeFile(path.join(dir, '2099-01-03.json'), JSON.stringify(legacy), 'utf8');
    const summary = await readShadowSummary();
    assert.equal(summary.buckets.approve.settled, 1);
    assert.equal(summary.families['goals-ft'].approve.settled, 1);
    assert.equal(summary.priceShopping.samples, 1);
    assert.equal(summary.priceShopping.avgGapPct, 0);
    assert.equal(summary.audit.eventCount, 0);
  } finally {
    if (previous === undefined) delete process.env.QWANTEJ_RULEBOOK_RESEARCH_DIR;
    else process.env.QWANTEJ_RULEBOOK_RESEARCH_DIR = previous;
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('audit trail is append-only, hash-chained and records promotion reviews', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'qwantej-shadow-audit-'));
  const previous = process.env.QWANTEJ_RULEBOOK_RESEARCH_DIR;
  process.env.QWANTEJ_RULEBOOK_RESEARCH_DIR = dir;
  try {
    const report = {
      dateIso: '2099-02-01',
      candidates: [
        candidate({
          verdict: 'approve',
          status: 'Win',
          odds: 2,
          payoutPerUnit: 2,
        }),
      ],
    } as unknown as Parameters<typeof saveShadowSnapshot>[0];
    await saveShadowSnapshot(report);

    let summary = await readShadowSummary();
    assert.equal(summary.audit.eventCount, 1);
    assert.equal(summary.audit.snapshotEvents, 1);
    assert.equal(summary.audit.chainValid, true);
    assert.equal(summary.audit.latest[0]?.type, 'snapshot');
    assert.equal(summary.audit.latest[0]?.candidateCount, 1);

    const hold = await recordPromotionReview({
      decision: 'hold',
      note: 'Keep monitoring forward sample',
      dateIso: '2099-02-01',
    });
    assert.equal(hold.event.type, 'promotion_review');
    assert.equal(hold.event.decision, 'hold');
    assert.equal(hold.event.note, 'Keep monitoring forward sample');
    assert.equal(hold.promotion.ready, false);

    summary = await readShadowSummary();
    assert.equal(summary.audit.eventCount, 2);
    assert.equal(summary.audit.decisionEvents, 1);
    assert.equal(summary.audit.chainValid, true);
    assert.equal(summary.audit.latest[0]?.decision, 'hold');

    await assert.rejects(
      () => recordPromotionReview({ decision: 'approve', note: 'premature' }),
      PromotionGateError
    );
    assert.equal(await verifyAuditChain(), true);

    const auditFile = path.join(dir, 'audit.jsonl');
    const lines = (await fs.readFile(auditFile, 'utf8')).trim().split('\n');
    assert.equal(lines.length, 2);
    const firstEvent = JSON.parse(lines[0]) as { contentHash: string; prevHash: string | null };
    assert.equal(firstEvent.prevHash, null);
    firstEvent.contentHash = '0'.repeat(64);
    lines[0] = JSON.stringify(firstEvent);
    await fs.writeFile(auditFile, `${lines.join('\n')}\n`, 'utf8');

    assert.equal(await verifyAuditChain(), false);
    const tampered = await readShadowSummary();
    assert.equal(tampered.audit.chainValid, false);
    assert.equal(tampered.audit.eventCount, 2);
  } finally {
    if (previous === undefined) delete process.env.QWANTEJ_RULEBOOK_RESEARCH_DIR;
    else process.env.QWANTEJ_RULEBOOK_RESEARCH_DIR = previous;
    await fs.rm(dir, { recursive: true, force: true });
  }
});
