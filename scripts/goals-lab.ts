/**
 * Goals-market calibration lab.
 *
 * Phase 0 of the goals-market review: an offline, reproducible answer to two
 * questions before any live rule is changed:
 *
 *   1. How well is the framework's `pModel` calibrated for O1.5 / U3.5 / O2.5?
 *   2. Which selection rules still look positive after the probability is
 *      shrunk by its own calibration slope?
 *
 * The population is every finished, genuinely prematch-priced fixture in the
 * slate archive, assessed point-in-time with the same `assessFixtureFramework`
 * path the live app uses. A separate, smaller table reports the deduped ledger
 * picks so the lab can be compared with the real ticket record.
 *
 * Usage:
 *   npx tsx scripts/goals-lab.ts
 *   npx tsx scripts/goals-lab.ts 2026-11-22 2026-12-09
 *   npx tsx scripts/goals-lab.ts --from 2026-11-22 --to 2026-12-09
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';

import type { Fixture } from '../src/types/fixtures.ts';
import type { LedgerTicket } from '../src/types/ledger.ts';
import {
  assessFixtureFramework,
} from '../src/framework/assessment.ts';
import {
  calibrateProbability,
  expectedValue,
  fitCalibration,
  type CalibrationFit,
} from '../src/framework/calibration.ts';
import { evaluateMarketSettlement } from '../src/utils/accaMath.ts';
import { resolveMarketSelection } from '../src/utils/marketSelection.ts';
import { inferPriceQuality } from '../src/utils/priceQuality.ts';
import {
  buildTeamKeyResolver,
  getFrameworkHistory,
} from '../server/lib/frameworkHistory.ts';
import { readLedger } from '../server/lib/ticketLedger.ts';
import { listArchivedSlateDates, readArchivedSlate } from '../server/lib/slateArchive.ts';
import {
  asPrematch,
  decisionTimeFor,
  toAssessmentInput,
} from './lib/research.ts';

const TARGET_KEYS = ['GOALS-O1.5', 'GOALS-U3.5', 'GOALS-U2.5', 'GOALS-O2.5', 'GOALS-O3.5'] as const;
type TargetKey = (typeof TARGET_KEYS)[number];

const KEY_LABELS: Record<TargetKey, string> = {
  'GOALS-O1.5': 'Over 1.5 Goals',
  'GOALS-U3.5': 'Under 3.5 Goals',
  'GOALS-U2.5': 'Under 2.5 Goals',
  'GOALS-O2.5': 'Over 2.5 Goals',
  'GOALS-O3.5': 'Over 3.5 Goals',
};

const TARGET_TICKET_KEYS = new Set<string>([
  'GOALS-O1.5',
  'GOALS-U3.5',
  'GOALS-U2.5',
  'GOALS-O2.5',
  'GOALS-O3.5',
]);

interface LabRow {
  dateIso: string;
  fixtureId: string;
  key: TargetKey;
  odds: number;
  pModel: number;
  pFair: number | null;
  edge: number | null;
  lambdaTotal: number | null;
  outcome: 0 | 1;
  profit: number;
}

interface LedgerRow {
  dateIso: string;
  fixtureId: string;
  key: string;
  odds: number;
  outcome: 0 | 1;
  profit: number;
}

interface Summary {
  n: number;
  wins: number;
  hit: number;
  avgOdds: number;
  implied: number;
  roi: number;
  meanP: number;
  meanPCal: number | null;
  rawEV: number;
  calEV: number | null;
  meanEdge: number | null;
  calEdge: number | null;
}

interface Rule {
  label: string;
  test: (row: LabRow) => boolean;
}

/* ------------------------------------------------------------------ */
/* Small maths helpers                                                 */
/* ------------------------------------------------------------------ */

const mean = (values: number[]): number =>
  values.length === 0 ? 0 : values.reduce((a, b) => a + b, 0) / values.length;

const round = (value: number, digits = 3): number => {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
};

const pct = (value: number | null): string =>
  value === null ? '—' : `${(value * 100).toFixed(1)}%`;

const signedPct = (value: number | null): string => {
  if (value === null) return '—';
  const sign = value >= 0 ? '+' : '';
  return `${sign}${(value * 100).toFixed(1)}%`;
};

/* ------------------------------------------------------------------ */
/* Archive -> model population                                         */
/* ------------------------------------------------------------------ */

/* ------------------------------------------------------------------ */
/* Summaries                                                           */
/* ------------------------------------------------------------------ */

function summarise(rows: readonly LabRow[], fit: CalibrationFit | null): Summary | null {
  if (rows.length === 0) return null;
  const wins = rows.filter((row) => row.outcome === 1).length;
  const hit = wins / rows.length;
  const avgOdds = mean(rows.map((row) => row.odds));
  const implied = mean(rows.map((row) => 1 / row.odds));
  const roi = mean(rows.map((row) => row.profit));
  const meanP = mean(rows.map((row) => row.pModel));
  const meanPCal = fit
    ? mean(rows.map((row) => calibrateProbability(row.pModel, fit)))
    : null;
  const rawEV = mean(rows.map((row) => expectedValue(row.pModel, row.odds)));
  const calEV = fit
    ? mean(
        rows.map((row) =>
          expectedValue(calibrateProbability(row.pModel, fit), row.odds)
        )
      )
    : null;
  const edges = rows
    .map((row) => row.edge)
    .filter((value): value is number => value !== null);
  const meanEdge = edges.length > 0 ? mean(edges) : null;
  const calEdges = fit
    ? rows
        .map((row) =>
          row.pFair === null
            ? null
            : calibrateProbability(row.pModel, fit) - row.pFair
        )
        .filter((value): value is number => value !== null)
    : [];
  const calEdge = calEdges.length > 0 ? mean(calEdges) : null;

  return {
    n: rows.length,
    wins,
    hit,
    avgOdds,
    implied,
    roi,
    meanP,
    meanPCal,
    rawEV,
    calEV,
    meanEdge,
    calEdge,
  };
}

function summariseLedger(rows: readonly LedgerRow[]) {
  if (rows.length === 0) return null;
  const wins = rows.filter((row) => row.outcome === 1).length;
  return {
    n: rows.length,
    wins,
    hit: wins / rows.length,
    avgOdds: mean(rows.map((row) => row.odds)),
    implied: mean(rows.map((row) => 1 / row.odds)),
    roi: mean(rows.map((row) => row.profit)),
  };
}

function rulesFor(key: TargetKey): Rule[] {
  const common: Rule[] = [
    { label: 'all rows', test: () => true },
    { label: 'pModel ≥ 0.80', test: (row) => row.pModel >= 0.8 },
    { label: 'pModel ≥ 0.85', test: (row) => row.pModel >= 0.85 },
    { label: 'pModel ≥ 0.88', test: (row) => row.pModel >= 0.88 },
    { label: 'pModel ≥ 0.90', test: (row) => row.pModel >= 0.9 },
    { label: 'pModel ≥ 0.92', test: (row) => row.pModel >= 0.92 },
    { label: 'edge ≥ 3pp', test: (row) => (row.edge ?? -1) >= 0.03 },
    { label: 'edge ≥ 5pp', test: (row) => (row.edge ?? -1) >= 0.05 },
    { label: 'edge ≥ 8pp', test: (row) => (row.edge ?? -1) >= 0.08 },
    { label: 'edge ≥ 10pp', test: (row) => (row.edge ?? -1) >= 0.1 },
  ];

  if (key === 'GOALS-O1.5') {
    return [
      ...common,
      { label: 'odds < 1.20', test: (row) => row.odds < 1.2 },
      { label: 'odds 1.20–1.30', test: (row) => row.odds >= 1.2 && row.odds < 1.3 },
      { label: 'odds ≥ 1.30', test: (row) => row.odds >= 1.3 },
      { label: 'lambda ≥ 3.0', test: (row) => (row.lambdaTotal ?? 0) >= 3.0 },
      { label: 'lambda ≥ 3.4', test: (row) => (row.lambdaTotal ?? 0) >= 3.4 },
      { label: 'lambda ≥ 3.6', test: (row) => (row.lambdaTotal ?? 0) >= 3.6 },
      { label: 'lambda ≥ 3.8', test: (row) => (row.lambdaTotal ?? 0) >= 3.8 },
      { label: 'lambda ≥ 4.0', test: (row) => (row.lambdaTotal ?? 0) >= 4.0 },
      {
        label: 'lambda ≥ 3.4 & p ≥ 0.85',
        test: (row) => (row.lambdaTotal ?? 0) >= 3.4 && row.pModel >= 0.85,
      },
      {
        label: 'lambda ≥ 3.8 & p ≥ 0.88',
        test: (row) => (row.lambdaTotal ?? 0) >= 3.8 && row.pModel >= 0.88,
      },
      {
        label: 'edge ≥ 5pp & odds ≥ 1.30',
        test: (row) => (row.edge ?? -1) >= 0.05 && row.odds >= 1.3,
      },
    ];
  }

  if (key === 'GOALS-U3.5') {
    return [
      ...common,
      { label: 'odds < 1.50', test: (row) => row.odds < 1.5 },
      { label: 'odds ≥ 1.50', test: (row) => row.odds >= 1.5 },
      { label: 'odds ≥ 1.60', test: (row) => row.odds >= 1.6 },
      { label: 'lambda ≤ 3.0', test: (row) => (row.lambdaTotal ?? 99) <= 3.0 },
      { label: 'lambda ≤ 2.8', test: (row) => (row.lambdaTotal ?? 99) <= 2.8 },
      { label: 'lambda ≤ 2.5', test: (row) => (row.lambdaTotal ?? 99) <= 2.5 },
      { label: 'lambda ≤ 2.2', test: (row) => (row.lambdaTotal ?? 99) <= 2.2 },
      {
        label: 'lambda ≤ 2.5 & p ≥ 0.72',
        test: (row) => (row.lambdaTotal ?? 99) <= 2.5 && row.pModel >= 0.72,
      },
      {
        label: 'lambda ≤ 2.5 & p ≥ 0.80',
        test: (row) => (row.lambdaTotal ?? 99) <= 2.5 && row.pModel >= 0.8,
      },
      {
        label: 'lambda ≤ 2.5 & odds ≥ 1.55',
        test: (row) => (row.lambdaTotal ?? 99) <= 2.5 && row.odds >= 1.55,
      },
    ];
  }

  if (key === 'GOALS-U2.5') {
    return [
      ...common,
      { label: 'odds ≥ 2.00', test: (row) => row.odds >= 2.0 },
      { label: 'lambda ≤ 2.6', test: (row) => (row.lambdaTotal ?? 99) <= 2.6 },
      { label: 'lambda ≤ 2.5', test: (row) => (row.lambdaTotal ?? 99) <= 2.5 },
    ];
  }

  if (key === 'GOALS-O3.5') {
    return [
      ...common,
      { label: 'odds < 2.00', test: (row) => row.odds < 2.0 },
      { label: 'odds ≥ 2.00', test: (row) => row.odds >= 2.0 },
      { label: 'odds ≥ 2.50', test: (row) => row.odds >= 2.5 },
      { label: 'lambda ≥ 3.0', test: (row) => (row.lambdaTotal ?? 0) >= 3.0 },
      { label: 'lambda ≥ 3.4', test: (row) => (row.lambdaTotal ?? 0) >= 3.4 },
      { label: 'lambda ≥ 3.8', test: (row) => (row.lambdaTotal ?? 0) >= 3.8 },
      {
        label: 'edge ≥ 5pp & odds ≥ 2.00',
        test: (row) => (row.edge ?? -1) >= 0.05 && row.odds >= 2.0,
      },
    ];
  }

  return [
    ...common,
    { label: 'odds < 1.60', test: (row) => row.odds < 1.6 },
    { label: 'odds ≥ 1.80', test: (row) => row.odds >= 1.8 },
    { label: 'lambda ≥ 3.0', test: (row) => (row.lambdaTotal ?? 0) >= 3.0 },
    { label: 'lambda ≥ 3.4', test: (row) => (row.lambdaTotal ?? 0) >= 3.4 },
  ];
}

/* ------------------------------------------------------------------ */
/* Output                                                              */
/* ------------------------------------------------------------------ */

function calibrationTable(
  rowsByKey: Map<TargetKey, LabRow[]>,
  fits: Map<TargetKey, CalibrationFit | null>
): string {
  const lines = [
    '| Market | n | Base rate | Mean pModel | Brier | Brier skill | Slope | Intercept |',
    '|---|---:|---:|---:|---:|---:|---:|---:|',
  ];
  for (const key of TARGET_KEYS) {
    const fit = fits.get(key) ?? null;
    const meanP = mean((rowsByKey.get(key) ?? []).map((row) => row.pModel));
    if (!fit) {
      lines.push(`| ${KEY_LABELS[key]} | 0 | — | — | — | — | — | — |`);
      continue;
    }
    lines.push(
      `| ${KEY_LABELS[key]} | ${fit.n} | ${pct(fit.baseRate)} | ${pct(meanP)} | ${round(
        fit.brier,
        3
      )} | ${fit.brierSkill === null ? '—' : signedPct(fit.brierSkill)} | ${round(
        fit.slope,
        2
      )} | ${round(fit.intercept, 2)} |`
    );
  }
  return lines.join('\n');
}

function performanceTable(
  rowsByKey: Map<TargetKey, LabRow[]>,
  fits: Map<TargetKey, CalibrationFit | null>
): string {
  const lines = [
    '| Market | n | Hit | Implied | ROI | Raw EV | Calibrated EV | Mean pModel | Mean calibrated p | Mean edge | Calibrated edge |',
    '|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|',
  ];
  for (const key of TARGET_KEYS) {
    const rows = rowsByKey.get(key) ?? [];
    const fit = fits.get(key) ?? null;
    const s = summarise(rows, fit);
    if (!s) {
      lines.push(`| ${KEY_LABELS[key]} | 0 | — | — | — | — | — | — | — | — | — |`);
      continue;
    }
    lines.push(
      `| ${KEY_LABELS[key]} | ${s.n} | ${pct(s.hit)} | ${pct(s.implied)} | ${signedPct(
        s.roi
      )} | ${signedPct(s.rawEV)} | ${signedPct(s.calEV)} | ${pct(s.meanP)} | ${pct(
        s.meanPCal
      )} | ${signedPct(s.meanEdge)} | ${signedPct(s.calEdge)} |`
    );
  }
  return lines.join('\n');
}

function ruleTable(
  key: TargetKey,
  rows: LabRow[],
  fit: CalibrationFit | null
): string {
  const lines = [
    '| Rule | n | Hit | Implied | ROI | Raw EV | Calibrated EV |',
    '|---|---:|---:|---:|---:|---:|---:|',
  ];
  for (const rule of rulesFor(key)) {
    const subset = rows.filter(rule.test);
    const s = summarise(subset, fit);
    if (!s) continue;
    lines.push(
      `| ${rule.label} | ${s.n} | ${pct(s.hit)} | ${pct(s.implied)} | ${signedPct(
        s.roi
      )} | ${signedPct(s.rawEV)} | ${signedPct(s.calEV)} |`
    );
  }
  return lines.join('\n');
}

function walkForwardTable(
  rowsByKey: Map<TargetKey, LabRow[]>,
  dates: string[]
): string {
  const splitIndex = Math.max(1, Math.floor(dates.length * 0.7));
  const fitDates = new Set(dates.slice(0, splitIndex));
  const lines = [
    `Fit window: ${dates[0]} to ${dates[Math.max(0, splitIndex - 1)]} · Test window: ${
      dates[splitIndex] ?? '—'
    } to ${dates[dates.length - 1] ?? '—'}`,
    '',
    '| Market | Hypothesis | Fit n | Test n | Fit slope | Test hit | Test implied | Test ROI | Test calibrated EV |',
    '|---|---|---:|---:|---:|---:|---:|---:|---:|',
  ];

  for (const key of TARGET_KEYS) {
    const rows = rowsByKey.get(key) ?? [];
    const fitRows = rows.filter((row) => fitDates.has(row.dateIso));
    const testRows = rows.filter((row) => !fitDates.has(row.dateIso));
    const fit = fitCalibration(
      fitRows.map((row) => ({ probability: row.pModel, outcome: row.outcome }))
    );
    const hypotheses: Rule[] =
      key === 'GOALS-O1.5'
        ? [
            { label: 'all', test: () => true },
            { label: 'lambda ≥ 3.4 & p ≥ 0.85', test: (row) => (row.lambdaTotal ?? 0) >= 3.4 && row.pModel >= 0.85 },
            { label: 'edge ≥ 5pp', test: (row) => (row.edge ?? -1) >= 0.05 },
          ]
        : key === 'GOALS-U3.5'
          ? [
              { label: 'all', test: () => true },
              { label: 'lambda ≤ 2.5 & p ≥ 0.72', test: (row) => (row.lambdaTotal ?? 99) <= 2.5 && row.pModel >= 0.72 },
              { label: 'edge ≥ 5pp', test: (row) => (row.edge ?? -1) >= 0.05 },
            ]
          : key === 'GOALS-O3.5'
            ? [
                { label: 'all', test: () => true },
                { label: 'edge ≥ 5pp', test: (row) => (row.edge ?? -1) >= 0.05 },
                { label: 'odds ≥ 2.00', test: (row) => row.odds >= 2.0 },
              ]
            : [{ label: 'all', test: () => true }];

    for (const hypothesis of hypotheses) {
      const s = summarise(testRows.filter(hypothesis.test), fit);
      if (!s) continue;
      lines.push(
        `| ${KEY_LABELS[key]} | ${hypothesis.label} | ${fitRows.length} | ${s.n} | ${
          fit ? round(fit.slope, 2) : '—'
        } | ${pct(s.hit)} | ${pct(s.implied)} | ${signedPct(s.roi)} | ${signedPct(
          s.calEV
        )} |`
      );
    }
  }
  return lines.join('\n');
}

function ledgerTable(ledgerByKey: Map<string, LedgerRow[]>): string {
  const lines = [
    '| Market | Unique picks | Hit | Implied | ROI | Avg odds |',
    '|---|---:|---:|---:|---:|---:|',
  ];
  for (const key of TARGET_KEYS) {
    const rows = ledgerByKey.get(key) ?? [];
    const s = summariseLedger(rows);
    if (!s) {
      lines.push(`| ${KEY_LABELS[key]} | 0 | — | — | — | — |`);
      continue;
    }
    lines.push(
      `| ${KEY_LABELS[key]} | ${s.n} | ${pct(s.hit)} | ${pct(s.implied)} | ${signedPct(
        s.roi
      )} | ${round(s.avgOdds, 2)} |`
    );
  }
  return lines.join('\n');
}

/* ------------------------------------------------------------------ */
/* Main                                                                */
/* ------------------------------------------------------------------ */

function parseDateArgs(): { from: string | null; to: string | null } {
  const args = process.argv.slice(2);
  const positional = args.filter((arg) => /^\d{4}-\d{2}-\d{2}$/.test(arg));
  const fromIndex = args.indexOf('--from');
  const toIndex = args.indexOf('--to');
  const from =
    fromIndex >= 0 && /^\d{4}-\d{2}-\d{2}$/.test(args[fromIndex + 1] ?? '')
      ? args[fromIndex + 1]
      : positional[0] ?? null;
  const to =
    toIndex >= 0 && /^\d{4}-\d{2}-\d{2}$/.test(args[toIndex + 1] ?? '')
      ? args[toIndex + 1]
      : positional[1] ?? null;
  return { from, to };
}

async function main(): Promise<void> {
  const { from, to } = parseDateArgs();
  const allDates = (await listArchivedSlateDates())
    .filter((date) => (from ? date >= from : true))
    .filter((date) => (to ? date <= to : true))
    .sort();

  if (allDates.length === 0) {
    console.error('No archived slates found for the requested date range.');
    process.exitCode = 1;
    return;
  }

  const history = await getFrameworkHistory();
  const resolveTeamKey = buildTeamKeyResolver(history);

  const rows: LabRow[] = [];
  const seen = new Set<string>();
  const fixturesById = new Map<string, Fixture>();
  let fixturesSeen = 0;
  let finishedWithScore = 0;
  let excludedNonPrematch = 0;
  let noModel = 0;
  let settledRows = 0;

  for (const dateIso of allDates) {
    const slate = await readArchivedSlate(dateIso);
    if (!slate) continue;
    const evaluationMs = decisionTimeFor(dateIso, slate.capturedAt, slate.fixtures);

    for (const stored of slate.fixtures) {
      fixturesSeen += 1;
      fixturesById.set(stored.id, stored);

      if (stored.status !== 'Finished') continue;
      const home = stored.score?.home;
      const away = stored.score?.away;
      if (typeof home !== 'number' || typeof away !== 'number') continue;
      finishedWithScore += 1;

      if (inferPriceQuality(stored) !== 'prematch') {
        excludedNonPrematch += 1;
        continue;
      }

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
      if (!assessment.model) {
        noModel += 1;
        continue;
      }

      const all = fixture.allMarkets ?? fixture.markets;
      const lambdaTotal = assessment.model.lambdaHome + assessment.model.lambdaAway;

      for (const key of TARGET_KEYS) {
        const market = all.find(
          (candidate) => resolveMarketSelection(candidate, fixture).key === key
        );
        if (!market || !Number.isFinite(market.odds) || market.odds <= 1) continue;

        const priced = assessment.markets.find(
          (candidate) => candidate.marketId === market.id
        );
        const pModel = priced?.pModel;
        if (
          pModel === null ||
          pModel === undefined ||
          !Number.isFinite(pModel)
        ) {
          continue;
        }

        const settlement = evaluateMarketSettlement(stored, market);
        if (settlement !== 'Win' && settlement !== 'Lost') continue;

        const rowKey = `${stored.id}:${key}`;
        if (seen.has(rowKey)) continue;
        seen.add(rowKey);

        const outcome: 0 | 1 = settlement === 'Win' ? 1 : 0;
        rows.push({
          dateIso,
          fixtureId: stored.id,
          key,
          odds: market.odds,
          pModel,
          pFair: priced?.pFair ?? null,
          edge: priced?.edge ?? null,
          lambdaTotal,
          outcome,
          profit: outcome === 1 ? market.odds - 1 : -1,
        });
        settledRows += 1;
      }
    }
  }

  /* Ledger picks, deduped by fixture/market. */
  const ledger = await readLedger();
  const ledgerRows: LedgerRow[] = [];
  const ledgerSeen = new Set<string>();

  for (const ticket of ledger.tickets as LedgerTicket[]) {
    for (const leg of ticket.legs) {
      if (leg.priceQuality !== 'prematch') continue;
      const fixture = fixturesById.get(leg.fixtureId);
      if (!fixture) continue;
      const archived = (fixture.allMarkets ?? fixture.markets).find(
        (market) => market.id === leg.marketId
      );
      if (!archived) continue;
      const key = resolveMarketSelection(archived, fixture).key;
      if (!TARGET_TICKET_KEYS.has(key)) continue;
      const settlement = evaluateMarketSettlement(fixture, archived);
      if (settlement !== 'Win' && settlement !== 'Lost') continue;
      const rowKey = `${leg.fixtureId}:${key}`;
      if (ledgerSeen.has(rowKey)) continue;
      ledgerSeen.add(rowKey);
      const outcome: 0 | 1 = settlement === 'Win' ? 1 : 0;
      ledgerRows.push({
        dateIso: fixture.matchDateIso,
        fixtureId: leg.fixtureId,
        key,
        odds: leg.odds,
        outcome,
        profit: outcome === 1 ? leg.odds - 1 : -1,
      });
    }
  }

  /* Group and fit. */
  const rowsByKey = new Map<TargetKey, LabRow[]>();
  const fits = new Map<TargetKey, CalibrationFit | null>();
  const ledgerByKey = new Map<string, LedgerRow[]>();

  for (const key of TARGET_KEYS) {
    const keyRows = rows.filter((row) => row.key === key);
    rowsByKey.set(key, keyRows);
    fits.set(
      key,
      fitCalibration(
        keyRows.map((row) => ({ probability: row.pModel, outcome: row.outcome }))
      )
    );
    ledgerByKey.set(
      key,
      ledgerRows.filter((row) => row.key === key)
    );
  }

  const report = [
    '# Goals-market calibration lab',
    '',
    `Window: **${allDates[0]} to ${allDates[allDates.length - 1]}** (${allDates.length} archived slates).`,
    '',
    `Fixtures seen: ${fixturesSeen.toLocaleString()} · finished with score: ${finishedWithScore.toLocaleString()} · prematch priced: ${(
      finishedWithScore - excludedNonPrematch
    ).toLocaleString()} · model-eligible: ${(finishedWithScore - excludedNonPrematch - noModel).toLocaleString()} · unique settled rows: ${settledRows.toLocaleString()}.`,
    '',
    `Excluded non-prematch prices: ${excludedNonPrematch.toLocaleString()} · no model (insufficient history): ${noModel.toLocaleString()}.`,
    '',
    '## Model calibration',
    '',
    calibrationTable(rowsByKey, fits),
    '',
    'A slope below 1 means the model is overconfident in its tails. The calibrated EV column below uses `intercept + slope × pModel`, so it is the honest test of a rule, not the raw model.',
    '',
    '## Full-sample performance (flat 1u)',
    '',
    performanceTable(rowsByKey, fits),
    '',
    '## Rule tests',
    '',
    'Treat any row with **n < 20** as noise. The point of this table is not to pick the best-looking row; it is to see whether any rule survives the calibrated-EV column.',
    '',
  ];

  for (const key of TARGET_KEYS) {
    report.push(`### ${KEY_LABELS[key]}`, '', ruleTable(key, rowsByKey.get(key) ?? [], fits.get(key) ?? null), '');
  }

  report.push(
    '## Walk-forward check',
    '',
    'Calibration is fitted on the first 70% of dates and applied to the remaining 30%. A rule that only works in the fit window is overfit.',
    '',
    walkForwardTable(rowsByKey, allDates),
    '',
    '## Deduped ledger picks (actual ticket record)',
    '',
    ledgerTable(ledgerByKey),
    '',
    'The ledger sample is much smaller than the model population and is repeated-leg-free by fixture/market. It is context, not the calibration sample.',
    '',
    '## Notes and limits',
    '',
    '- The model population is every finished prematch-priced fixture with enough history, not just the fixtures the ticket engine picked. That is deliberate: it measures the model, not the selector.',
    '- `pFair` is the de-vigged benchmark price. Raw `edge = pModel − pFair`; calibrated edge uses the shrunk probability.',
    '- A positive raw EV with a negative calibrated EV is the signature of an overconfident model, not an edge.',
    '- Walk-forward splits by date, not by fixture; competitions overlap across dates, so treat the test window as a sanity check, not a fully independent holdout.',
    '- Rows are deduped by fixture/market. The ledger table is also deduped, so it matches the match-level review rather than the inflated ticket-leg totals.',
    '',
  );

  const markdown = report.join('\n');
  const outDir = path.join(process.cwd(), 'data', 'goals-lab');
  await fs.mkdir(outDir, { recursive: true });
  const label = `${allDates[0]}_to_${allDates[allDates.length - 1]}`;
  const mdPath = path.join(outDir, `goals-lab-${label}.md`);
  const jsonPath = path.join(outDir, `goals-lab-${label}.json`);

  const payload = {
    generatedAt: new Date().toISOString(),
    window: { from: allDates[0], to: allDates[allDates.length - 1], slates: allDates.length },
    coverage: {
      fixturesSeen,
      finishedWithScore,
      excludedNonPrematch,
      noModel,
      settledRows,
    },
    calibration: Object.fromEntries(
      TARGET_KEYS.map((key) => [key, fits.get(key) ?? null])
    ),
    performance: Object.fromEntries(
      TARGET_KEYS.map((key) => [key, summarise(rowsByKey.get(key) ?? [], fits.get(key) ?? null)])
    ),
    rules: Object.fromEntries(
      TARGET_KEYS.map((key) => [
        key,
        rulesFor(key)
          .map((rule) => ({
            rule: rule.label,
            summary: summarise((rowsByKey.get(key) ?? []).filter(rule.test), fits.get(key) ?? null),
          }))
          .filter((entry) => entry.summary !== null),
      ])
    ),
    ledger: Object.fromEntries(
      TARGET_KEYS.map((key) => [key, summariseLedger(ledgerByKey.get(key) ?? [])])
    ),
  };

  await fs.writeFile(mdPath, markdown, 'utf8');
  await fs.writeFile(jsonPath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');

  console.log(markdown);
  console.log(`\nSaved:\n  ${mdPath}\n  ${jsonPath}`);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
