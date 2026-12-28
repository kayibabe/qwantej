import 'dotenv/config';
import { promises as fs } from 'node:fs';
import path from 'node:path';

import type { Fixture } from '../src/types/fixtures.ts';
import { assessFixtureFramework } from '../src/framework/assessment.ts';
import {
  calibratePlattProbability,
  fitPlattCalibration,
  type PlattCalibrationFit,
} from '../src/framework/calibration.ts';
import {
  evaluateMarketSettlement,
  isDecidedSettlement,
  marketSettlementMetrics,
} from '../src/utils/accaMath.ts';
import { resolveMarketSelection, isHiddenGoalSelectionKey } from '../src/utils/marketSelection.ts';
import { inferPriceQuality } from '../src/utils/priceQuality.ts';
import {
  buildTeamKeyResolver,
  getFrameworkHistory,
} from '../server/lib/frameworkHistory.ts';
import { listArchivedSlateDates, readArchivedSlate } from '../server/lib/slateArchive.ts';
import { fixtureClusterRoiCi } from '../server/lib/roiPromotion.ts';
import { cnt, pad, round1, round2, seededRandom } from './lib/cli.ts';
import { asPrematch, decisionTimeFor, toAssessmentInput } from './lib/research.ts';

/**
 * Sweet-spot lab: derives sweet-spot rules per market family from the archive.
 *
 * Mirrors scripts/goals-lab.ts sample construction (point-in-time framework
 * assessment of every finished, genuinely prematch-priced fixture) and the
 * scripts/sweet-spots.ts evaluation method (flat 1u, fixture-clustered 95%
 * bootstrap interval, split-half stability, walk-forward holdout).
 *
 * Usage:
 *   npx tsx scripts/sweetspot-lab.ts
 *   npx tsx scripts/sweetspot-lab.ts --family=BTTS
 */
const BOOTSTRAP_ITERATIONS = 2000;
const MIN_SETTLED = 20;
const MIN_WALKFORWARD = 10;

const pct = (value: number | null): string =>
  value === null ? '   -' : `${value.toFixed(1)}%`;
const signed = (value: number | null): string =>
  value === null ? '   -' : `${value >= 0 ? '+' : ''}${value.toFixed(1)}`;

export interface LabRow {
  dateIso: string;
  fixtureId: string;
  competition: string;
  country: string;
  homeTeam: string;
  awayTeam: string;
  scoreHome: number;
  scoreAway: number;
  marketType: string;
  selectionKey: string;
  selectionLabel: string;
  odds: number;
  pModel: number;
  pModelCalibrated: number | null;
  pUsed: number | null;
  pFair: number | null;
  status: string;
  confidence: string;
  lambdaTotal: number | null;
  stake: number;
  returned: number;
  won: boolean;
}

const roiOf = (rows: LabRow[]): number | null => {
  const stake = rows.reduce((acc, r) => acc + r.stake, 0);
  if (stake <= 0) return null;
  const returned = rows.reduce((acc, r) => acc + r.returned, 0);
  return round1(((returned - stake) / stake) * 100);
};

interface Summary {
  n: number;
  settled: number;
  wins: number;
  losses: number;
  hitRate: number | null;
  avgOdds: number | null;
  avgPModel: number | null;
  avgPFair: number | null;
  stake: number;
  pnl: number;
  roi: number | null;
  ci: [number, number] | null;
  h1: number | null;
  h2: number | null;
  wfTestRoi: number | null;
  wfTestN: number;
}

function summarize(
  rows: LabRow[],
  key: string,
  midpoint: string,
  wfSplit: string
): Summary {
  let stake = 0;
  let returned = 0;
  let wins = 0;
  let losses = 0;
  let oddsSum = 0;
  let pModelSum = 0;
  let pFairSum = 0;
  let pFairWeight = 0;
  for (const r of rows) {
    stake += r.stake;
    returned += r.returned;
    oddsSum += r.odds * r.stake;
    pModelSum += r.pModel * r.stake;
    if (r.pFair !== null) {
      pFairSum += r.pFair * r.stake;
      pFairWeight += r.stake;
    }
    if (r.won) wins += r.stake;
    else if (r.stake > 0) losses += r.stake;
  }
  const decided = wins + losses;
  const stakeDays = new Set(rows.filter((r) => r.stake > 0).map((r) => r.dateIso));
  const ci =
    decided >= MIN_SETTLED && stakeDays.size >= 2
      ? fixtureClusterRoiCi(
          rows.map((r) => ({
            fixtureId: r.fixtureId,
            odds: r.odds,
            won: r.won,
            stake: r.stake,
            returned: r.returned,
          })),
          BOOTSTRAP_ITERATIONS,
          seededRandom(`${key}|${rows.length}`)
        )
      : null;
  const pnl = round2(returned - stake);
  const testRows = rows.filter((r) => r.dateIso > wfSplit);
  return {
    n: rows.length,
    settled: decided,
    wins: round1(wins),
    losses: round1(losses),
    hitRate: decided > 0 ? round1((wins / decided) * 100) : null,
    avgOdds: stake > 0 ? round2(oddsSum / stake) : null,
    avgPModel: stake > 0 ? round1((pModelSum / stake) * 100) : null,
    avgPFair: pFairWeight > 0 ? round1((pFairSum / pFairWeight) * 100) : null,
    stake: round2(stake),
    pnl,
    roi: stake > 0 ? round1((pnl / stake) * 100) : null,
    ci,
    h1: roiOf(rows.filter((r) => r.dateIso <= midpoint)),
    h2: roiOf(rows.filter((r) => r.dateIso > midpoint)),
    wfTestN: testRows.length,
    wfTestRoi: roiOf(testRows),
  };
}

function printSummary(label: string, s: Summary): void {
  const ci = s.ci ? `${s.ci[0].toFixed(1)}..${s.ci[1].toFixed(1)}` : '-';
  console.log(
    [
      pad(label.slice(0, 44), 45),
      pad(cnt(s.n), 6, true),
      pad(pct(s.hitRate), 7, true),
      pad(s.avgOdds === null ? '-' : s.avgOdds.toFixed(2), 6, true),
      pad(pct(s.avgPModel), 6, true),
      pad(pct(s.avgPFair), 6, true),
      pad(signed(s.roi), 7, true),
      pad(ci, 15, true),
      pad(signed(s.h1), 7, true),
      pad(signed(s.h2), 7, true),
      pad(`${s.wfTestN}/${pct(s.wfTestRoi)}`, 13, true),
    ].join(' ')
  );
}

const MIN_CAL_ROWS = 100;

function fitFamilyCalibrators(rows: LabRow[]): Record<string, PlattCalibrationFit> {
  const byFamily = new Map<string, Array<{ probability: number; outcome: 0 | 1 }>>();
  for (const row of rows) {
    const family = row.selectionKey.split('-')[0];
    const list = byFamily.get(family) ?? [];
    list.push({ probability: row.pModel, outcome: row.won ? 1 : 0 });
    byFamily.set(family, list);
  }
  const out: Record<string, PlattCalibrationFit> = {};
  for (const [family, points] of byFamily) {
    if (points.length < MIN_CAL_ROWS) continue;
    const fit = fitPlattCalibration(points);
    if (!fit || !Number.isFinite(fit.slope) || fit.slope <= 0 || fit.slope > 3) continue;
    out[family] = fit;
  }
  return out;
}

async function loadRows(): Promise<{
  rows: LabRow[];
  dates: string[];
  fixturesSeen: number;
  prematchFinished: number;
  modelEligible: number;
}> {
  const dates = (await listArchivedSlateDates()).sort();
  const history = await getFrameworkHistory();
  const resolveTeamKey = buildTeamKeyResolver(history);
  const rows: LabRow[] = [];
  const seen = new Set<string>();
  let fixturesSeen = 0;
  let prematchFinished = 0;
  let modelEligible = 0;

  for (const dateIso of dates) {
    const slate = await readArchivedSlate(dateIso);
    if (!slate) continue;
    const evaluationMs = decisionTimeFor(dateIso, slate.capturedAt, slate.fixtures);
    for (const stored of slate.fixtures) {
      fixturesSeen += 1;
      if (stored.status !== 'Finished') continue;
      const home = stored.score?.home;
      const away = stored.score?.away;
      if (typeof home !== 'number' || typeof away !== 'number') continue;
      if (inferPriceQuality(stored) !== 'prematch') continue;
      prematchFinished += 1;

      const fixture = asPrematch(stored);
      let assessment: ReturnType<typeof assessFixtureFramework>;
      try {
        assessment = assessFixtureFramework(
          toAssessmentInput(fixture, resolveTeamKey),
          history,
          { nowMs: evaluationMs }
        );
      } catch {
        continue;
      }
      if (!assessment.model) continue;
      modelEligible += 1;
      const lambdaTotal = assessment.model.lambdaHome + assessment.model.lambdaAway;

      const all = fixture.allMarkets ?? fixture.markets;
      for (const market of all) {
        const selection = resolveMarketSelection(market, fixture);
        if (selection.key.startsWith('DNB-')) continue;
        if (isHiddenGoalSelectionKey(selection.key)) continue;
        if (
          !['BTTS', 'Goals', 'Double Chance', '1X2'].includes(market.marketType)
        ) {
          continue;
        }
        if (!Number.isFinite(market.odds) || market.odds <= 1) continue;
        const evaluated = assessment.markets.find((m) => m.marketId === market.id);
        if (!evaluated || evaluated.pModel === null) continue;
        // The Picks view only receives markets with a finite framework edge, so
        // rows with no de-vigged fair price can never appear in app filtering.
        if (evaluated.pFair === null || evaluated.status === 'INSUFFICIENT_DATA') {
          continue;
        }
        const settlement = evaluateMarketSettlement(stored, market);
        if (!isDecidedSettlement(settlement)) continue;
        const metrics = marketSettlementMetrics(settlement, market.odds, 1);
        if (metrics.settled === 0 || metrics.stake === 0) continue;

        const rowKey = `${stored.id}:${selection.key}`;
        if (seen.has(rowKey)) continue;
        seen.add(rowKey);

        rows.push({
          dateIso,
          fixtureId: stored.id,
          competition: stored.competition,
          country: stored.country,
          homeTeam: stored.homeTeam,
          awayTeam: stored.awayTeam,
          scoreHome: home,
          scoreAway: away,
          marketType: market.marketType,
          selectionKey: selection.key,
          selectionLabel: selection.label,
          odds: market.odds,
          pModel: evaluated.pModel,
          pModelCalibrated: null,
          pUsed: null,
          pFair: evaluated.pFair,
          status: evaluated.status,
          confidence: evaluated.confidence,
          lambdaTotal,
          stake: metrics.stake,
          returned: metrics.returns,
          won: metrics.returns > 0,
        });
      }
    }
  }

  rows.sort((a, b) => a.dateIso.localeCompare(b.dateIso));
  // Point-in-time Platt calibration per family (fit only on prior dates).
  const byDate = new Map<string, LabRow[]>();
  for (const row of rows) {
    const list = byDate.get(row.dateIso) ?? [];
    list.push(row);
    byDate.set(row.dateIso, list);
  }
  const orderedDates = [...byDate.keys()].sort();
  const prior: LabRow[] = [];
  for (const dateIso of orderedDates) {
    const dayRows = byDate.get(dateIso) ?? [];
    const fits = fitFamilyCalibrators(prior);
    for (const row of dayRows) {
      const fit = fits[row.selectionKey.split('-')[0]];
      row.pModelCalibrated = fit ? calibratePlattProbability(row.pModel, fit) : null;
      row.pUsed = row.pModelCalibrated ?? row.pModel;
    }
    prior.push(...dayRows);
  }
  return { rows, dates, fixturesSeen, prematchFinished, modelEligible };
}

const ODDS_BANDS: Array<{ label: string; min: number; max: number }> = [
  { label: '1.00-1.19', min: 1.0, max: 1.2 },
  { label: '1.20-1.29', min: 1.2, max: 1.3 },
  { label: '1.30-1.39', min: 1.3, max: 1.4 },
  { label: '1.40-1.49', min: 1.4, max: 1.5 },
  { label: '1.50-1.59', min: 1.5, max: 1.6 },
  { label: '1.60-1.69', min: 1.6, max: 1.7 },
  { label: '1.70-1.79', min: 1.7, max: 1.8 },
  { label: '1.80-1.99', min: 1.8, max: 2.0 },
  { label: '2.00-2.19', min: 2.0, max: 2.2 },
  { label: '2.20-2.49', min: 2.2, max: 2.5 },
  { label: '2.50-2.99', min: 2.5, max: 3.0 },
  { label: '3.00-3.99', min: 3.0, max: 4.0 },
  { label: '4.00+', min: 4.0, max: Number.POSITIVE_INFINITY },
];

// Coarser odds windows mirroring the BTTS 1.30-1.50 rule shape.
const ODDS_WINDOWS: Array<{ label: string; min: number; max: number }> = [
  { label: '1.10-1.30', min: 1.1, max: 1.3 },
  { label: '1.20-1.40', min: 1.2, max: 1.4 },
  { label: '1.20-1.50', min: 1.2, max: 1.5 },
  { label: '1.30-1.50', min: 1.3, max: 1.5 },
  { label: '1.30-1.60', min: 1.3, max: 1.6 },
  { label: '1.30-1.70', min: 1.3, max: 1.7 },
  { label: '1.40-1.70', min: 1.4, max: 1.7 },
  { label: '1.50-1.80', min: 1.5, max: 1.8 },
  { label: '1.50-2.00', min: 1.5, max: 2.0 },
  { label: '1.60-2.10', min: 1.6, max: 2.1 },
  { label: '1.80-2.50', min: 1.8, max: 2.5 },
  { label: '2.00-3.00', min: 2.0, max: 3.0 },
  { label: '2.50-4.00', min: 2.5, max: 4.0 },
];

const MODEL_FLOORS = [50, 55, 60, 65, 70, 75, 80, 85, 90];
const EDGE_FLOORS = [0, 0.02, 0.05];

/**
 * Rules shipped in src/utils/marketSweetspots.ts. Evaluated here so the
 * published rule parameters can be reproduced from the archive.
 */
const SHIPPED_RULES = [
  {
    label: 'BTTS legacy (guarded): Yes',
    marketType: 'BTTS',
    keys: ['BTTS-YES'],
    minModel: 65,
    minOdds: 1.3,
    maxOdds: 1.5,
    minEdgeOverFairPct: 5,
  },
  {
    label: 'Goals: Under 2.5',
    marketType: 'Goals',
    keys: ['GOALS-U2.5'],
    minModel: 65,
    minOdds: 1.7,
    maxOdds: 2.2,
    minEdgeOverFairPct: 0,
  },
  {
    label: 'Double Chance: X2',
    marketType: 'Double Chance',
    keys: ['DC-X2'],
    minModel: 75,
    minOdds: 1.3,
    maxOdds: 1.7,
    minEdgeOverFairPct: 0,
  },
  {
    label: 'Match Result: Away win',
    marketType: '1X2',
    keys: ['1X2-A'],
    minModel: 50,
    minOdds: 1.7,
    maxOdds: 2.2,
    minEdgeOverFairPct: 0,
  },
] as const;

function ruleEvidence(
  rule: (typeof SHIPPED_RULES)[number],
  rows: LabRow[],
  midpoint: string,
  wfSplit: string,
  devEnd: string,
  lockStart: string
): Summary & {
  rule: string;
  devRoi: number | null;
  devN: number;
  lockRoi: number | null;
  lockN: number;
  competitions: number;
  top5Share: number | null;
  dropTop5Roi: number | null;
  worstLeaveOneCompRoi: number | null;
} {
  const list = rows.filter(
    (r) =>
      r.marketType === rule.marketType &&
      qualifiesRule(
        r,
        [...rule.keys],
        rule.minModel,
        rule.minOdds,
        rule.maxOdds,
        0,
        rule.minEdgeOverFairPct ?? 0
      )
  );
  const s = summarize(list, rule.label, midpoint, wfSplit);
  const dev = list.filter((r) => r.dateIso <= devEnd);
  const lock = list.filter((r) => r.dateIso >= lockStart);

  let profit = 0;
  const fixturePnl = new Map<string, number>();
  const compPnl = new Map<string, number>();
  for (const r of list) {
    const pnl = r.returned - r.stake;
    profit += pnl;
    fixturePnl.set(r.fixtureId, (fixturePnl.get(r.fixtureId) ?? 0) + pnl);
    compPnl.set(r.competition, (compPnl.get(r.competition) ?? 0) + pnl);
  }
  const fixtureProfits = [...fixturePnl.values()].sort((a, b) => b - a);
  const top5 = fixtureProfits.slice(0, 5).reduce((acc, value) => acc + value, 0);
  const bestComp = Math.max(0, ...compPnl.values());

  return {
    ...s,
    rule: rule.label,
    devRoi: roiOf(dev),
    devN: dev.length,
    lockRoi: roiOf(lock),
    lockN: lock.length,
    competitions: compPnl.size,
    top5Share: profit > 0 ? round1((top5 / profit) * 100) : null,
    dropTop5Roi:
      s.stake > 0 ? round1(((profit - top5) / s.stake) * 100) : null,
    worstLeaveOneCompRoi:
      s.stake > 0 ? round1(((profit - bestComp) / s.stake) * 100) : null,
  };
}

const usedP = (r: LabRow): number => r.pUsed ?? r.pModelCalibrated ?? r.pModel;
const derivedEdge = (r: LabRow): number => usedP(r) * r.odds - 1;

function qualifiesRule(
  r: LabRow,
  selectionKeys: string[],
  minModelPct: number,
  minOdds: number,
  maxOdds: number,
  minEdge: number,
  minEdgeOverFairPct = 0
): boolean {
  if (!selectionKeys.includes(r.selectionKey)) return false;
  if (r.pModel * 100 < minModelPct) return false;
  if (r.odds < minOdds || r.odds > maxOdds) return false;
  if (['REJECTED', 'INSUFFICIENT_DATA', 'SCREEN_ONLY'].includes(r.status)) return false;
  if (derivedEdge(r) <= minEdge) return false;
  if (minEdgeOverFairPct > 0) {
    if (r.pFair === null) return false;
    const edgeOverFair = (usedP(r) - r.pFair) * 100;
    if (edgeOverFair < minEdgeOverFairPct) return false;
  }
  return true;
}

function isSweetSpot(s: Summary): boolean {
  return (
    s.n >= MIN_SETTLED &&
    s.roi !== null &&
    s.roi > 0 &&
    s.ci !== null &&
    s.ci[0] > 0 &&
    s.h1 !== null &&
    s.h1 > 0 &&
    s.h2 !== null &&
    s.h2 > 0
  );
}

function header(): string {
  return [
    pad('rule', 45),
    pad('n', 6, true),
    pad('hit%', 7, true),
    pad('odd', 6, true),
    pad('pMod', 6, true),
    pad('fair', 6, true),
    pad('ROI', 7, true),
    pad('95% CI', 15, true),
    pad('H1', 7, true),
    pad('H2', 7, true),
    pad('WF n/ROI', 13, true),
  ].join(' ');
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const familyFilter = args
    .find((arg) => arg.startsWith('--family='))
    ?.split('=')[1];

  const { rows, dates, fixturesSeen, prematchFinished, modelEligible } =
    await loadRows();
  const allDates = [...new Set(rows.map((r) => r.dateIso))].sort();
  const midpoint = allDates[Math.floor((allDates.length - 1) / 2)] ?? '';
  const wfIndex = Math.max(1, Math.floor(dates.length * 0.7));
  const wfSplit = dates[wfIndex - 1] ?? '';

  console.log('SWEET-SPOT LAB - point-in-time model population, all listed FT markets');
  console.log(
    `Window: ${dates[0]} .. ${dates[dates.length - 1]} (${dates.length} slates) · split ${midpoint} · walk-forward test > ${wfSplit}`
  );
  console.log(
    `Fixtures seen ${fixturesSeen} · finished prematch-priced ${prematchFinished} · model-eligible ${modelEligible} · settled market rows ${rows.length}`
  );

  const families = [
    { type: 'BTTS', keys: ['BTTS-YES'] },
    { type: 'Goals', keys: null as string[] | null },
    { type: 'Double Chance', keys: null as string[] | null },
    { type: '1X2', keys: null as string[] | null },
  ].filter((f) => !familyFilter || f.type === familyFilter);

  const out: Record<string, unknown> = {};

  for (const family of families) {
    const familyRows = rows.filter((r) => r.marketType === family.type);
    const presentKeys = [
      ...new Set(familyRows.map((r) => r.selectionKey)),
    ].sort();
    console.log('');
    console.log(`=== ${family.type} — ${familyRows.length} rows, selections: ${presentKeys.join(', ')}`);

    // Selection coverage
    console.log(header());
    console.log('-'.repeat(160));
    for (const key of presentKeys) {
      const keyRows = familyRows.filter((r) => r.selectionKey === key);
      printSummary(key, summarize(keyRows, key, midpoint, wfSplit));
    }

    // Candidate selections: BTTS rule is Yes-only; for other families evaluate
    // each selection key individually and family-wide.
    const candidateSets: Array<{ label: string; keys: string[] }> = [];
    if (family.type === 'BTTS') {
      candidateSets.push({ label: 'BTTS-YES', keys: ['BTTS-YES'] });
    } else {
      for (const key of presentKeys) candidateSets.push({ label: key, keys: [key] });
      candidateSets.push({ label: `${family.type} (any)`, keys: presentKeys });
    }

    const results: Array<{
      label: string;
      keys: string[];
      minModel: number;
      minOdds: number;
      maxOdds: number;
      minEdge: number;
      s: Summary;
    }> = [];

    for (const cand of candidateSets) {
      for (const floor of MODEL_FLOORS) {
        for (const window of ODDS_WINDOWS) {
          for (const minEdge of EDGE_FLOORS) {
            const subset = familyRows.filter((r) =>
              qualifiesRule(r, cand.keys, floor, window.min, window.max, minEdge)
            );
            if (subset.length < MIN_SETTLED) continue;
            const label = `${cand.label} p>=${floor} odds ${window.label} edge>${(minEdge * 100).toFixed(0)}%`;
            const s = summarize(subset, label, midpoint, wfSplit);
            results.push({
              label,
              keys: cand.keys,
              minModel: floor,
              minOdds: window.min,
              maxOdds: window.max,
              minEdge,
              s,
            });
          }
        }
      }
    }

    results.sort((a, b) => (b.s.roi ?? -999) - (a.s.roi ?? -999));

    console.log('');
    console.log('TOP 25 POSITIVE CELLS BY ROI (n >= 20, edge threshold applied)');
    console.log(header());
    console.log('-'.repeat(160));
    for (const row of results.filter((r) => (r.s.roi ?? 0) > 0).slice(0, 25)) {
      printSummary(row.label, row.s);
    }

    const sweet = results.filter((r) => isSweetSpot(r.s));
    console.log('');
    console.log(`SWEET SPOTS (n>=${MIN_SETTLED}, ROI>0, CI low>0, H1>0, H2>0): ${sweet.length}`);
    for (const row of sweet.slice(0, 30)) printSummary(row.label, row.s);

    const stable = results.filter(
      (r) =>
        (r.s.roi ?? 0) > 0 &&
        r.s.h1 !== null &&
        r.s.h1 > 0 &&
        r.s.h2 !== null &&
        r.s.h2 > 0
    );
    console.log('');
    console.log(`STABLE BUT CI CROSSES ZERO (ROI>0, H1>0, H2>0): ${stable.length}`);
    for (const row of stable.slice(0, 30)) printSummary(row.label, row.s);

    const wfPass = results.filter(
      (r) =>
        (r.s.roi ?? 0) > 0 &&
        r.s.wfTestN >= MIN_WALKFORWARD &&
        (r.s.wfTestRoi ?? 0) > 0
    );
    console.log('');
    console.log(`POSITIVE FULL SAMPLE + POSITIVE WALK-FORWARD TEST (test n>=${MIN_WALKFORWARD}): ${wfPass.length}`);
    for (const row of wfPass.slice(0, 30)) printSummary(row.label, row.s);

    if (family.type === 'BTTS') {
      const exact = familyRows.filter((r) =>
        qualifiesRule(r, ['BTTS-YES'], 65, 1.3, 1.5, 0, 5)
      );
      console.log('');
      console.log('BTTS RULE CHECK: BTTS Yes, pModel>=65%, odds 1.30-1.50, used EV>0, edge-over-fair>=5pp, not rejected');
      printSummary('BTTS guarded rule', summarize(exact, 'btts-rule', midpoint, wfSplit));

      // Bad-zone check from the UI clause.
      const yesRows = familyRows.filter((r) => r.selectionKey === 'BTTS-YES');
      const badZone = yesRows.filter((r) => {
        const fair = r.pModel * 100;
        return (
          r.odds >= 1.7 ||
          fair < 55 ||
          (fair >= 50 && fair < 60 && r.odds >= 1.5 && r.odds <= 1.8)
        );
      });
      console.log('BTTS BAD ZONE CHECK (odds>=1.7 or pModel<55 or 50-60 & odds 1.5-1.8)');
      printSummary('BTTS bad zone', summarize(badZone, 'btts-bad', midpoint, wfSplit));
      printSummary(
        'BTTS not-bad zone',
        summarize(
          yesRows.filter((r) => !badZone.includes(r)),
          'btts-nonbad',
          midpoint,
          wfSplit
        )
      );
    }

    out[family.type] = {
      rows: familyRows.length,
      selections: presentKeys,
      sweet: sweet.slice(0, 40).map((r) => ({ ...r, s: r.s })),
      stable: stable.slice(0, 40).map((r) => ({ ...r, s: r.s })),
      walkForward: wfPass.slice(0, 40).map((r) => ({ ...r, s: r.s })),
      top: results.slice(0, 60).map((r) => ({ ...r, s: r.s })),
    };

    // Band matrix: selection x odds band (no model floor) for context.
    console.log('');
    console.log('MARKET x ODDS BAND (all model probabilities, edge>0)');
    console.log(header());
    console.log('-'.repeat(160));
    const banded = new Map<string, LabRow[]>();
    for (const r of familyRows) {
      if (derivedEdge(r) <= 0) continue;
      const band =
        ODDS_BANDS.find((b) => r.odds >= b.min && r.odds < b.max)?.label ?? '4.00+';
      const key = `${r.selectionKey} @ ${band}`;
      const list = banded.get(key) ?? [];
      list.push(r);
      banded.set(key, list);
    }
    const bandRows = [...banded.entries()]
      .filter(([, list]) => list.length >= MIN_SETTLED)
      .map(([key, list]) => ({
        key,
        s: summarize(list, key, midpoint, wfSplit),
      }))
      .sort((a, b) => (b.s.roi ?? -999) - (a.s.roi ?? -999));
    for (const row of bandRows) printSummary(row.key, row.s);
  }

  console.log('');
  console.log('=== SHIPPED SWEET-SPOT RULES (app-eligible rows, flat 1u) ===');
  const devDateCount = Math.max(1, Math.round(allDates.length * 0.7));
  const devEnd = allDates[devDateCount - 1] ?? '';
  const lockStart = allDates[devDateCount] ?? '';
  console.log(
    `Dev rows <= ${devEnd} (${devDateCount} dates) · lockbox rows >= ${lockStart} (${allDates.length - devDateCount} dates)`
  );
  const shipped = SHIPPED_RULES.filter(
    (rule) => !familyFilter || rule.marketType === familyFilter
  ).map((rule) => ruleEvidence(rule, rows, midpoint, wfSplit, devEnd, lockStart));
  for (const s of shipped) {
    const ci = s.ci ? `${s.ci[0].toFixed(1)}..${s.ci[1].toFixed(1)}` : '-';
    console.log('');
    console.log(
      `${s.rule}: n=${s.n} hit=${pct(s.hitRate)} odds=${s.avgOdds?.toFixed(2) ?? '-'} pModel=${pct(s.avgPModel)} pFair=${pct(s.avgPFair)}`
    );
    console.log(
      `  ROI=${signed(s.roi)}% CI=${ci} · dev=${signed(s.devRoi)}% (n=${s.devN}) · lockbox=${signed(s.lockRoi)}% (n=${s.lockN}) · H1(split ${midpoint})=${signed(s.h1)}% · H2=${signed(s.h2)}%`
    );
    console.log(
      `  top5 profit share=${s.top5Share === null ? '-' : `${s.top5Share.toFixed(1)}%`} · drop-top-5 ROI=${signed(s.dropTop5Roi)}% · worst leave-one-comp-out ROI=${signed(s.worstLeaveOneCompRoi)}% across ${s.competitions} competitions`
    );
  }

  const outDir = path.join(process.cwd(), 'data', 'sweetspot-lab');
  await fs.mkdir(outDir, { recursive: true });
  const outPath = path.join(
    outDir,
    `sweetspot-lab-${dates[0]}_to_${dates[dates.length - 1]}${familyFilter ? `-${familyFilter}` : ''}.json`
  );
  await fs.writeFile(
    outPath,
    `${JSON.stringify(
      {
        generatedAt: new Date().toISOString(),
        window: { from: dates[0], to: dates[dates.length - 1], slates: dates.length },
        midpoint,
        walkForwardTestAfter: wfSplit,
        dateSplit: { devEnd, lockStart },
        coverage: { fixturesSeen, prematchFinished, modelEligible, rows: rows.length },
        families: out,
        shippedRules: shipped,
      },
      null,
      2
    )}\n`,
    'utf8'
  );
  const rowsPath = path.join(
    outDir,
    `sweetspot-rows-${dates[0]}_to_${dates[dates.length - 1]}${familyFilter ? `-${familyFilter}` : ''}.json`
  );
  await fs.writeFile(rowsPath, `${JSON.stringify(rows)}\n`, 'utf8');
  console.log(`\nSaved: ${outPath}`);
  console.log(`Rows: ${rowsPath}`);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
