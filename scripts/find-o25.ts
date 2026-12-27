import 'dotenv/config';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { Fixture, MarketOption } from '../src/types/fixtures.ts';
import type { O25ScanRow } from '../src/types/o25.ts';
import { assessFixtureFramework } from '../src/framework/assessment.ts';
import { evaluateMarketSettlement } from '../src/utils/accaMath.ts';
import { resolveMarketSelection } from '../src/utils/marketSelection.ts';
import { summariseO25Backtest } from '../src/utils/o25Backtest.ts';
import { inferPriceQuality } from '../src/utils/priceQuality.ts';
import { writeJsonAtomic } from '../server/lib/atomicWrite.ts';
import {
  buildTeamKeyResolver,
  getFrameworkHistory,
} from '../server/lib/frameworkHistory.ts';
import { getMarketCalibration } from '../server/lib/marketCalibration.ts';
import {
  listArchivedSlateDates,
  readArchivedSlate,
} from '../server/lib/slateArchive.ts';
import { getTodayIsoDate } from '../server/lib/time.ts';
import { padTruncate as pad } from './lib/cli.ts';
import {
  asPrematch,
  decisionTimeFor,
  toAssessmentInput,
} from './lib/research.ts';

/**
 * Standalone Over 2.5 Goals scanner over the durable slate archive.
 *
 * Mirrors the observed record: available odds >= 1.24 and framework model
 * probability >= 86.2%. No upstream API call is made; model probabilities are
 * re-derived point-in-time from finished results in the archive.
 *
 *   npm run o25:scan
 *   npm run o25:scan -- 2026-11-27
 *   npm run o25:scan -- 2026-11-20 2026-11-30
 *   npm run o25:scan -- --all
 *   npm run o25:scan -- --qualified-only
 *   npm run o25:scan -- --min-p 0.80 --min-odds 1.25
 *   npm run o25:backfill                    # all archived slates -> cached scan
 *   npm run o25:scan -- --all --label trial # custom named cache
 */
const MIN_ODDS = 1.24;
const MIN_P_MODEL = 0.862;
const OVER_25_KEY = 'GOALS-O2.5';

const rawArgs = process.argv.slice(2);
const scanAll = rawArgs.includes('--all');
const qualifiedOnly = rawArgs.includes('--qualified-only');
const dateArgs = rawArgs.filter((arg) => /^\d{4}-\d{2}-\d{2}$/.test(arg));

function numericArg(name: string): number | undefined {
  const index = rawArgs.indexOf(name);
  if (index < 0) return undefined;
  const value = Number(rawArgs[index + 1]);
  return Number.isFinite(value) ? value : undefined;
}

function namedArg(name: string): string | undefined {
  const index = rawArgs.indexOf(name);
  if (index < 0) return undefined;
  const value = rawArgs[index + 1];
  if (!value || value.startsWith('--')) {
    throw new Error(`Missing value for ${name}.`);
  }
  return value;
}

const minOdds = numericArg('--min-odds') ?? MIN_ODDS;
const minPModel = numericArg('--min-p') ?? MIN_P_MODEL;

function csvCell(value: unknown): string {
  const text = value === null || value === undefined ? '' : String(value);
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

async function main(): Promise<void> {
  const nowMs = Date.now();
  const todayIso = getTodayIsoDate();
  const allDates = await listArchivedSlateDates();

  let dates: string[];
  if (scanAll) {
    dates = allDates;
  } else if (dateArgs.length >= 2) {
    const [from, to] = dateArgs;
    dates = allDates.filter((date) => date >= from && date <= to);
  } else if (dateArgs.length === 1) {
    dates = allDates.filter((date) => date === dateArgs[0]);
  } else {
    dates = allDates.filter((date) => date >= todayIso);
    if (dates.length === 0 && allDates.length > 0) dates = [allDates[0]];
  }

  dates.sort(); // archive listing is newest-first; results read oldest-first.

  if (dates.length === 0) {
    console.error('No archived slates found for the requested date range.');
    process.exitCode = 1;
    return;
  }

  const [history, calibration] = await Promise.all([
    getFrameworkHistory(),
    getMarketCalibration(),
  ]);
  const resolveTeamKey = buildTeamKeyResolver(history);

  const rows: O25ScanRow[] = [];
  const nearMisses: O25ScanRow[] = [];
  let fixturesChecked = 0;
  let o25MarketsChecked = 0;
  let livePrices = 0;

  for (const dateIso of dates) {
    const slate = await readArchivedSlate(dateIso);
    if (!slate || slate.fixtures.length === 0) continue;

    const evaluationMs =
      dateIso >= todayIso
        ? nowMs
        : decisionTimeFor(dateIso, slate.capturedAt, slate.fixtures);

    for (const stored of slate.fixtures) {
      // Live scans must not surface matches that have already kicked off.
      if (
        stored.kickoffTimestamp &&
        stored.kickoffTimestamp <= evaluationMs
      ) {
        continue;
      }
      const fixture = asPrematch(stored);
      fixturesChecked += 1;

      const all = fixture.allMarkets ?? fixture.markets;
      const o25Market = all.find(
        (market) => resolveMarketSelection(market, fixture).key === OVER_25_KEY
      );
      if (!o25Market || !Number.isFinite(o25Market.odds)) continue;
      o25MarketsChecked += 1;

      const odds = o25Market.odds;
      if (odds < minOdds) continue;

      const assessment = assessFixtureFramework(
        toAssessmentInput(fixture, resolveTeamKey),
        history,
        {
          nowMs: evaluationMs,
          calibration,
          config: { minOdds },
        }
      );
      const priced = assessment.markets.find(
        (market) =>
          market.marketId === o25Market.id ||
          market.selectionKey === OVER_25_KEY
      );
      if (!priced) continue;

      const priceQuality = inferPriceQuality(stored);
      if (priceQuality !== 'prematch') livePrices += 1;
      const score = stored.score;
      const matchResult =
        score &&
        typeof score.home === 'number' &&
        typeof score.away === 'number' &&
        Number.isFinite(score.home) &&
        Number.isFinite(score.away)
          ? `${score.home}-${score.away}`
          : null;
      const selectionResult = evaluateMarketSettlement(stored, {
        id: o25Market.id,
        label: o25Market.label,
        marketType: o25Market.marketType,
      });

      const row: O25ScanRow = {
        dateIso,
        fixtureId: fixture.id,
        match: `${fixture.homeTeam} vs ${fixture.awayTeam}`,
        competition: fixture.competition,
        country: fixture.country,
        kickoff: fixture.kickoffTime,
        odds,
        bookmaker: priced.executionBook ?? o25Market.bookmaker ?? null,
        pModel: priced.pModel ?? 0,
        pFair: priced.pFair,
        edge: priced.edge,
        ev: priced.ev,
        evStress: priced.evStress,
        fairOdds: priced.fairOdds,
        modelXgHome: assessment.model?.lambdaHome ?? null,
        modelXgAway: assessment.model?.lambdaAway ?? null,
        confidence: priced.confidence,
        status: priced.status,
        reasonCodes: priced.reasonCodes,
        flags: priced.flags,
        oddsAgeSeconds: priced.oddsAgeSeconds,
        priceQuality,
        matchStatus: stored.status,
        matchResult,
        selectionResult,
      };

      if (
        priced.status === 'INSUFFICIENT_DATA' ||
        row.pModel === 0 ||
        !Number.isFinite(row.pModel)
      ) {
        continue;
      }

      if (row.pModel >= minPModel) {
        if (!qualifiedOnly || row.status === 'QUALIFIED') rows.push(row);
      } else {
        nearMisses.push(row);
      }
    }
  }

  rows.sort((a, b) => b.pModel - a.pModel || b.odds - a.odds);
  nearMisses.sort((a, b) => b.pModel - a.pModel);
  const topNearMisses = nearMisses.slice(0, 10);
  const backtest = summariseO25Backtest(rows);

  const requestedLabel = namedArg('--label');
  if (requestedLabel && !/^[A-Za-z0-9_-]+$/.test(requestedLabel)) {
    throw new Error(
      `Invalid --label "${requestedLabel}". Use letters, numbers, _ and - only.`
    );
  }
  const label =
    requestedLabel ??
    (dates.length === 1
      ? dates[0]
      : `${dates[0]}_to_${dates[dates.length - 1]}`);
  const outDir = path.join(process.cwd(), 'data', 'o25-scans');
  await fs.mkdir(outDir, { recursive: true });
  const csvPath = path.join(outDir, `o25-${label}.csv`);
  const jsonPath = path.join(outDir, `o25-${label}.json`);

  const header = [
    'dateIso',
    'fixtureId',
    'match',
    'competition',
    'country',
    'kickoff',
    'odds',
    'bookmaker',
    'pModel',
    'pFair',
    'edge',
    'ev',
    'evStress',
    'fairOdds',
    'modelXgHome',
    'modelXgAway',
    'confidence',
    'status',
    'reasonCodes',
    'flags',
    'oddsAgeSeconds',
    'priceQuality',
    'matchStatus',
    'matchResult',
    'selectionResult',
  ];
  const csvLines = [
    header.join(','),
    ...rows.map((row) =>
      header.map((key) => csvCell(row[key as keyof O25ScanRow])).join(',')
    ),
  ];
  await fs.writeFile(csvPath, `${csvLines.join('\n')}\n`, 'utf8');

  const payload = {
    generatedAt: new Date(nowMs).toISOString(),
    criteria: {
      selectionKey: OVER_25_KEY,
      minOdds,
      minPModel,
      frameworkQualifiedOnly: qualifiedOnly,
      prematchOnly: false,
    },
    dates,
    summary: {
      slates: dates.length,
      fixturesChecked,
      o25MarketsChecked,
      qualifying: rows.length,
      nearMisses: nearMisses.length,
      livePrices,
    },
    rows,
    nearMisses: topNearMisses,
    backtest,
  };
  await writeJsonAtomic(jsonPath, payload);

  console.log(
    `Over 2.5 Goals | odds >= ${minOdds.toFixed(2)} | pModel >= ${(minPModel * 100).toFixed(1)}%` +
      (qualifiedOnly ? ' | framework QUALIFIED only' : '')
  );
  console.log(
    `Dates: ${dates[0]}${dates.length > 1 ? ` .. ${dates[dates.length - 1]}` : ''}` +
      ` (${dates.length} archived slates)`
  );
  console.log(
    `Checked ${fixturesChecked} fixtures / ${o25MarketsChecked} priced O2.5 markets -> ${rows.length} qualifying\n`
  );

  if (rows.length > 0) {
    console.log(
      `${pad('DATE', 12)}${pad('KICKOFF', 14)}${pad('MATCH', 38)}${pad('COMP', 22)}` +
        `${pad('ODDS', 6)}${pad('PMODEL', 9)}${pad('EV', 8)}${pad('M-STATUS', 12)}` +
        `${pad('RESULT', 18)}${pad('STATUS', 18)}${pad('REASONS', 26)}`
    );
    console.log('-'.repeat(183));
    for (const row of rows) {
      const result = row.matchResult
        ? `${row.matchResult} · ${row.selectionResult}`
        : row.selectionResult;
      console.log(
        `${pad(row.dateIso, 12)}${pad(row.kickoff, 14)}${pad(row.match, 38)}${pad(row.competition, 22)}` +
          `${pad(row.odds.toFixed(2), 6)}${pad(`${(row.pModel * 100).toFixed(1)}%`, 9)}` +
          `${pad(row.ev === null ? 'n/a' : `${(row.ev * 100).toFixed(1)}%`, 8)}` +
          `${pad(row.matchStatus, 12)}${pad(result, 18)}${pad(row.status, 18)}` +
          `${pad(row.reasonCodes.join(', ') || '-', 26)}`
      );
    }
  } else {
    console.log('No matches qualify on the current archived slates.');
    if (topNearMisses.length > 0) {
      console.log(
        `\nClosest O2.5 markets (odds >= ${minOdds.toFixed(2)}), by model probability:`
      );
      for (const row of topNearMisses) {
        console.log(
          `  ${row.dateIso} ${pad(row.match, 36)} odds ${row.odds.toFixed(2)}` +
            ` pModel ${(row.pModel * 100).toFixed(1)}% status ${row.status}`
        );
      }
    }
  }

  // hitRate/roi are already percentage points (66.7 = 66.7%).
  const pct = (value: number | null): string =>
    value === null ? 'n/a' : `${value.toFixed(1)}%`;
  console.log(
    `\nBacktest (flat 1u, ${backtest.scope}): ${backtest.settled} settled · ` +
      `${backtest.wins}W/${backtest.losses}L/${backtest.voids}V · ` +
      `hit ${pct(backtest.hitRate)} · ` +
      `net ${backtest.netPnl >= 0 ? '+' : ''}${backtest.netPnl.toFixed(2)}u · ` +
      `ROI ${pct(backtest.roi)} · ${backtest.pending} pending`
  );

  console.log(`\nCSV : ${path.relative(process.cwd(), csvPath)}`);
  console.log(`JSON: ${path.relative(process.cwd(), jsonPath)}`);
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
