import type {
  AiAccumulatorPerformanceRow,
  AiAccumulatorResponse,
  AiPerformanceResponse,
  AiPerformanceRow,
  AiPerformanceSourceRow,
  AiPick,
  AiTicketLeg,
} from '../../src/types/ai.ts';
import type { AccaLeg, SettlementStatus } from '../../src/types/fixtures.ts';
import {
  evaluateMarketSettlement,
  evaluateTicketSettlement,
  marketSettlementMetrics,
} from '../../src/utils/accaMath.ts';
import {
  isBackfilledModelVersion,
  listAiDeskDates,
  readAiDeskArchive,
} from './aiDeskArchive.ts';
import { readArchivedSlate, type ArchivedSlate } from './slateArchive.ts';
import { closingQuotesBySelection } from './ticketLedger.ts';

/**
 * Grades archived AI Desk picks against the settled slates already on disk.
 *
 * A single pick is counted once per matchday even if the desk was refreshed
 * several times: the newest snapshot wins. Void markets are reported but stay
 * out of the hit rate and ROI denominators; a flat one-unit stake is used so
 * ROI is comparable across score bands without staking-policy assumptions.
 */

export interface AiPerformanceQuery {
  fromDateIso?: string;
  toDateIso?: string;
  modelVersion?: string;
}

const SCORE_BANDS = [
  { key: 'score-90', label: '90–100', min: 90 },
  { key: 'score-80', label: '80–89', min: 80 },
  { key: 'score-70', label: '70–79', min: 70 },
  { key: 'score-60', label: '60–69', min: 60 },
  { key: 'score-00', label: 'Below 60', min: 0 },
] as const;

interface Tally {
  decided: number;
  wins: number;
  losses: number;
  voids: number;
  profitUnits: number;
  oddsSum: number;
  scoreSum: number;
  brierModelSum: number;
  brierFairSum: number;
  brierCount: number;
}

const emptyTally = (): Tally => ({
  decided: 0,
  wins: 0,
  losses: 0,
  voids: 0,
  profitUnits: 0,
  oddsSum: 0,
  scoreSum: 0,
  brierModelSum: 0,
  brierFairSum: 0,
  brierCount: 0,
});

const round = (value: number, digits: number): number => {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
};

function scoreBandKey(score: number): string {
  return (SCORE_BANDS.find((band) => score >= band.min) ?? SCORE_BANDS[SCORE_BANDS.length - 1]).key;
}

function addPick(tally: Tally, pick: AiPick, status: SettlementStatus): void {
  const metrics = marketSettlementMetrics(status, pick.odds);
  if (metrics.settled === 0) return;

  tally.voids += metrics.voids;
  tally.decided += metrics.stake;
  tally.wins += metrics.wins;
  tally.losses += metrics.losses;
  tally.profitUnits += metrics.netPnl;
  tally.oddsSum += pick.odds * metrics.stake;
  tally.scoreSum += pick.aiScore * metrics.stake;
  // Brier only over fully decided picks: half results have no clean 0/1 outcome.
  if (status === 'Win' || status === 'Lost') {
    const outcome = status === 'Win' ? 1 : 0;
    tally.brierModelSum += (pick.pModel - outcome) ** 2;
    tally.brierFairSum += (pick.pFair - outcome) ** 2;
    tally.brierCount += 1;
  }
}

function toRow(key: string, label: string, tally: Tally): AiPerformanceRow {
  return {
    key,
    label,
    settled: tally.decided,
    wins: tally.wins,
    losses: tally.losses,
    voids: tally.voids,
    hitRate:
      tally.decided > 0 ? round((tally.wins / tally.decided) * 100, 1) : null,
    roiPct:
      tally.decided > 0
        ? round((tally.profitUnits / tally.decided) * 100, 1)
        : null,
    profitUnits: round(tally.profitUnits, 2),
    avgOdds: tally.decided > 0 ? round(tally.oddsSum / tally.decided, 2) : null,
    avgAiScore: tally.decided > 0 ? round(tally.scoreSum / tally.decided, 1) : null,
    brierModel:
      tally.brierCount > 0 ? round(tally.brierModelSum / tally.brierCount, 4) : null,
    brierFair:
      tally.brierCount > 0 ? round(tally.brierFairSum / tally.brierCount, 4) : null,
  };
}

interface EdgeOutcome {
  edge: number;
  win: 0 | 1;
}

/** Chance a random winner outranks a random loser on the given score. */
function residualAuc(pairs: EdgeOutcome[]): number | null {
  const positives = pairs.filter((pair) => pair.win === 1);
  const negatives = pairs.filter((pair) => pair.win === 0);
  if (positives.length === 0 || negatives.length === 0) return null;
  let total = 0;
  for (const positive of positives) {
    for (const negative of negatives) {
      total +=
        positive.edge > negative.edge ? 1 : positive.edge === negative.edge ? 0.5 : 0;
    }
  }
  return round(total / (positives.length * negatives.length), 4);
}

function toSourceRow(
  key: AiPerformanceSourceRow['key'],
  label: string,
  tally: Tally,
  auc: number | null
): AiPerformanceSourceRow {
  return {
    key,
    label,
    settled: tally.decided,
    hitRate: tally.decided > 0 ? round((tally.wins / tally.decided) * 100, 1) : null,
    roiPct:
      tally.decided > 0 ? round((tally.profitUnits / tally.decided) * 100, 1) : null,
    profitUnits: round(tally.profitUnits, 2),
    brierModel:
      tally.brierCount > 0 ? round(tally.brierModelSum / tally.brierCount, 4) : null,
    brierFair:
      tally.brierCount > 0 ? round(tally.brierFairSum / tally.brierCount, 4) : null,
    residualAuc: auc,
  };
}

interface ArchivedPick {
  dateIso: string;
  generatedAt: string;
  updatedAt: string;
  reconstructed: boolean;
  pick: AiPick;
}

interface ArchivedAccumulator {
  dateIso: string;
  generatedAt: string;
  updatedAt: string;
  reconstructed: boolean;
  ticket: AiAccumulatorResponse;
}

interface AccumulatorTally {
  settled: number;
  wins: number;
  losses: number;
  voids: number;
  profitUnits: number;
  oddsSum: number;
  legsSum: number;
  jointSum: number;
  jointCount: number;
  brierModelSum: number;
  brierFairSum: number;
  brierFairCount: number;
  logLossModelSum: number;
  logLossFairSum: number;
  logLossFairCount: number;
  clvSum: number;
  clvCount: number;
}

const emptyAccumulatorTally = (): AccumulatorTally => ({
  settled: 0,
  wins: 0,
  losses: 0,
  voids: 0,
  profitUnits: 0,
  oddsSum: 0,
  legsSum: 0,
  jointSum: 0,
  jointCount: 0,
  brierModelSum: 0,
  brierFairSum: 0,
  brierFairCount: 0,
  logLossModelSum: 0,
  logLossFairSum: 0,
  logLossFairCount: 0,
  clvSum: 0,
  clvCount: 0,
});

function toAccumulatorRow(
  key: string,
  label: string,
  tally: AccumulatorTally
): AiAccumulatorPerformanceRow {
  return {
    key,
    label,
    settled: tally.settled,
    legs: tally.legsSum,
    wins: tally.wins,
    losses: tally.losses,
    voids: tally.voids,
    hitRate:
      tally.settled > 0 ? round((tally.wins / tally.settled) * 100, 1) : null,
    roiPct:
      tally.settled > 0
        ? round((tally.profitUnits / tally.settled) * 100, 1)
        : null,
    profitUnits: round(tally.profitUnits, 2),
    avgOdds: tally.settled > 0 ? round(tally.oddsSum / tally.settled, 2) : null,
    avgLegs: tally.settled > 0 ? round(tally.legsSum / tally.settled, 1) : null,
    avgJointProbabilityPct:
      tally.jointCount > 0 ? round((tally.jointSum / tally.jointCount) * 100, 1) : null,
    brierModel:
      tally.jointCount > 0 ? round(tally.brierModelSum / tally.jointCount, 4) : null,
    brierFair:
      tally.brierFairCount > 0
        ? round(tally.brierFairSum / tally.brierFairCount, 4)
        : null,
    logLossModel:
      tally.jointCount > 0
        ? round(tally.logLossModelSum / tally.jointCount, 4)
        : null,
    logLossFair:
      tally.logLossFairCount > 0
        ? round(tally.logLossFairSum / tally.logLossFairCount, 4)
        : null,
    clvSample: tally.clvCount,
    avgClvPct:
      tally.clvCount > 0 ? round(tally.clvSum / tally.clvCount, 2) : null,
  };
}

const clampProbability = (probability: number): number =>
  Math.min(Math.max(probability, 1e-6), 1 - 1e-6);

const logLoss = (probability: number, outcome: number): number => {
  const p = clampProbability(probability);
  return -(outcome * Math.log(p) + (1 - outcome) * Math.log(1 - p));
};

const ACCUMULATOR_PROBABILITY_BUCKETS = [
  { key: 'prob-under-20', label: 'Joint chance <20%', max: 0.2 },
  { key: 'prob-20-39', label: 'Joint chance 20–39%', max: 0.4 },
  { key: 'prob-40-59', label: 'Joint chance 40–59%', max: 0.6 },
  { key: 'prob-60-plus', label: 'Joint chance 60%+', max: Infinity },
] as const;

const ACCUMULATOR_ODDS_BANDS = [
  { key: 'odds-under-2', label: 'Odds <2.00', max: 2 },
  { key: 'odds-2-299', label: 'Odds 2.00–2.99', max: 3 },
  { key: 'odds-3-499', label: 'Odds 3.00–4.99', max: 5 },
  { key: 'odds-5-999', label: 'Odds 5.00–9.99', max: 10 },
  { key: 'odds-10-plus', label: 'Odds 10.00+', max: Infinity },
] as const;

function accumulatorJointProbability(ticket: AiAccumulatorResponse): number | null {
  if (
    typeof ticket.jointProbability === 'number' &&
    Number.isFinite(ticket.jointProbability) &&
    ticket.jointProbability > 0
  ) {
    return ticket.jointProbability;
  }
  if (ticket.legs.length === 0) return null;
  let product = 1;
  for (const leg of ticket.legs) {
    if (!Number.isFinite(leg.pModel) || leg.pModel <= 0) return null;
    product *= leg.pModel;
  }
  return product;
}

function accumulatorFairProbability(ticket: AiAccumulatorResponse): number | null {
  if (ticket.legs.length === 0) return null;
  let product = 1;
  for (const leg of ticket.legs) {
    if (typeof leg.pFair !== 'number' || !Number.isFinite(leg.pFair) || leg.pFair <= 0) {
      return null;
    }
    product *= leg.pFair;
  }
  return product;
}

function accumulatorClvPct(
  ticket: AiAccumulatorResponse,
  closingQuotes: Map<string, { closingOdds: number }>
): number | null {
  if (ticket.legs.length === 0) return null;
  let placed = 1;
  let closing = 1;
  for (const leg of ticket.legs) {
    const quote = closingQuotes.get(`${leg.fixtureId}:${leg.marketId}`);
    if (!quote || !(quote.closingOdds > 1)) return null;
    placed *= leg.odds;
    closing *= quote.closingOdds;
  }
  return (placed / closing - 1) * 100;
}

function accumulatorLegsAsAccaLegs(ticket: AiAccumulatorResponse): AccaLeg[] {
  return ticket.legs.map((leg: AiTicketLeg) => ({
    fixtureId: leg.fixtureId,
    homeTeam: leg.homeTeam,
    awayTeam: leg.awayTeam,
    competition: leg.competition,
    kickoffTime: leg.kickoffTime,
    marketId: leg.marketId,
    marketLabel: leg.label,
    marketType: leg.marketType,
    odds: leg.odds,
    impliedProbability: leg.odds > 1 ? 100 / leg.odds : 0,
    rationale: '',
    bookmaker: leg.bookmaker ?? undefined,
  }));
}

function addAccumulatorTally(
  tally: AccumulatorTally,
  ticket: AiAccumulatorResponse,
  status: SettlementStatus,
  settlementReturn: number,
  joint: number | null,
  fair: number | null,
  clvPct: number | null
): void {
  if (status === 'Void') {
    tally.voids += 1;
    return;
  }
  if (status !== 'Win' && status !== 'Lost') return;

  const win = status === 'Win';
  tally.settled += 1;
  if (win) tally.wins += 1;
  else tally.losses += 1;
  tally.profitUnits += win ? settlementReturn - 1 : -1;
  tally.oddsSum += ticket.totalOdds;
  tally.legsSum += ticket.legs.length;

  if (joint !== null) {
    tally.jointSum += joint;
    tally.jointCount += 1;
    const outcome = win ? 1 : 0;
    tally.brierModelSum += (joint - outcome) ** 2;
    tally.logLossModelSum += logLoss(joint, outcome);
  }
  if (fair !== null) {
    const outcome = win ? 1 : 0;
    tally.brierFairSum += (fair - outcome) ** 2;
    tally.logLossFairSum += logLoss(fair, outcome);
    tally.brierFairCount += 1;
    tally.logLossFairCount += 1;
  }
  if (clvPct !== null) {
    tally.clvSum += clvPct;
    tally.clvCount += 1;
  }
}

function accumulatorRows(
  tallies: Map<string, { label: string; tally: AccumulatorTally }>
): AiAccumulatorPerformanceRow[] {
  return [...tallies.entries()]
    .map(([key, entry]) => toAccumulatorRow(key, entry.label, entry.tally))
    .sort((a, b) => b.settled - a.settled || a.label.localeCompare(b.label));
}

export async function computeAiPerformance(
  query: AiPerformanceQuery = {}
): Promise<AiPerformanceResponse> {
  const dates = (await listAiDeskDates()).filter(
    (dateIso) =>
      (!query.fromDateIso || dateIso >= query.fromDateIso) &&
      (!query.toDateIso || dateIso <= query.toDateIso)
  );

  const byPick = new Map<string, ArchivedPick>();
  const byAccumulator = new Map<string, ArchivedAccumulator>();
  let snapshots = 0;
  let reconstructed = 0;
  let archivedPicks = 0;
  let archivedTickets = 0;

  for (const dateIso of dates) {
    const archive = await readAiDeskArchive(dateIso);
    if (!archive) continue;
    for (const snapshot of archive.snapshots) {
      if (
        query.modelVersion &&
        snapshot.modelVersion !== query.modelVersion
      ) {
        continue;
      }
      snapshots += 1;
      if (isBackfilledModelVersion(snapshot.modelVersion)) reconstructed += 1;
      archivedPicks += snapshot.picks.length;
      for (const record of snapshot.accumulators ?? []) {
        const ticket = record.ticket;
        if (!ticket || !Array.isArray(ticket.legs) || ticket.legs.length < 2) continue;
        archivedTickets += 1;
        const legKey = ticket.legs
          .map((leg) => `${leg.fixtureId}:${leg.marketId}`)
          .sort()
          .join(',');
        const key = `${dateIso}|${legKey}`;
        const previous = byAccumulator.get(key);
        const newer =
          !previous ||
          ticket.generatedAt > previous.ticket.generatedAt ||
          (ticket.generatedAt === previous.ticket.generatedAt &&
            snapshot.updatedAt > previous.updatedAt);
        if (newer) {
          byAccumulator.set(key, {
            dateIso,
            generatedAt: snapshot.generatedAt,
            updatedAt: snapshot.updatedAt,
            reconstructed: isBackfilledModelVersion(snapshot.modelVersion),
            ticket,
          });
        }
      }
      for (const pick of snapshot.picks) {
        const key = `${dateIso}|${pick.fixtureId}|${pick.marketId}`;
        const previous = byPick.get(key);
        // A replayed snapshot keeps the original decision time, so the write
        // time breaks ties: a re-backfill after a model change must win over
        // the older run instead of being silently ignored.
        const newer =
          !previous ||
          snapshot.generatedAt > previous.generatedAt ||
          (snapshot.generatedAt === previous.generatedAt &&
            snapshot.updatedAt > previous.updatedAt);
        if (newer) {
          byPick.set(key, {
            dateIso,
            generatedAt: snapshot.generatedAt,
            updatedAt: snapshot.updatedAt,
            reconstructed: isBackfilledModelVersion(snapshot.modelVersion),
            pick,
          });
        }
      }
    }
  }

  const overall = emptyTally();
  const live = emptyTally();
  const replayed = emptyTally();
  const edgeOutcomes: Record<'all' | 'live' | 'reconstructed', EdgeOutcome[]> = {
    all: [],
    live: [],
    reconstructed: [],
  };
  const bandTallies = new Map<string, Tally>(
    SCORE_BANDS.map((band) => [band.key, emptyTally()])
  );
  const slates = new Map<string, Promise<ArchivedSlate | null>>();
  let pending = 0;

  for (const entry of byPick.values()) {
    let slatePromise = slates.get(entry.dateIso);
    if (!slatePromise) {
      slatePromise = readArchivedSlate(entry.dateIso);
      slates.set(entry.dateIso, slatePromise);
    }
    const slate = await slatePromise;
    const fixture = slate?.fixtures.find((item) => item.id === entry.pick.fixtureId);
    if (!fixture) {
      pending += 1;
      continue;
    }

    const market = [...(fixture.allMarkets ?? []), ...fixture.markets].find(
      (item) => item.id === entry.pick.marketId
    );
    const status = evaluateMarketSettlement(
      fixture,
      market ?? {
        id: entry.pick.marketId,
        label: entry.pick.label,
        marketType: entry.pick.marketType,
      }
    );
    addPick(overall, entry.pick, status);
    addPick(entry.reconstructed ? replayed : live, entry.pick, status);
    const bandTally = bandTallies.get(scoreBandKey(entry.pick.aiScore));
    if (bandTally) addPick(bandTally, entry.pick, status);
    if (status === 'Win' || status === 'Lost') {
      const outcome: EdgeOutcome = { edge: entry.pick.edge, win: status === 'Win' ? 1 : 0 };
      edgeOutcomes.all.push(outcome);
      edgeOutcomes[entry.reconstructed ? 'reconstructed' : 'live'].push(outcome);
    }
    if (status === 'Pending' || status === 'Live') pending += 1;
  }

  const accumulatorOverall = emptyAccumulatorTally();
  const accumulatorBuckets = new Map(
    ACCUMULATOR_PROBABILITY_BUCKETS.map((bucket) => [bucket.key, emptyAccumulatorTally()])
  );
  const accumulatorOddsBands = new Map<string, { label: string; tally: AccumulatorTally }>();
  const accumulatorLengths = new Map<string, { label: string; tally: AccumulatorTally }>();
  const accumulatorMarkets = new Map<string, { label: string; tally: AccumulatorTally }>();
  const accumulatorLeagues = new Map<string, { label: string; tally: AccumulatorTally }>();
  const ensureAccumulatorTally = (
    map: Map<string, { label: string; tally: AccumulatorTally }>,
    key: string,
    label: string
  ): AccumulatorTally => {
    let entry = map.get(key);
    if (!entry) {
      entry = { label, tally: emptyAccumulatorTally() };
      map.set(key, entry);
    }
    return entry.tally;
  };

  const closingQuotes =
    byAccumulator.size > 0
      ? await closingQuotesBySelection()
      : new Map<string, { closingOdds: number }>();
  let accumulatorPending = 0;
  let accumulatorClvTickets = 0;

  for (const entry of byAccumulator.values()) {
    let slatePromise = slates.get(entry.dateIso);
    if (!slatePromise) {
      slatePromise = readArchivedSlate(entry.dateIso);
      slates.set(entry.dateIso, slatePromise);
    }
    const slate = await slatePromise;
    const settlement = evaluateTicketSettlement(
      accumulatorLegsAsAccaLegs(entry.ticket),
      slate?.fixtures ?? [],
      1
    );
    const status = settlement.status;
    if (status === 'Pending' || status === 'Live') accumulatorPending += 1;

    const joint = accumulatorJointProbability(entry.ticket);
    const fair = accumulatorFairProbability(entry.ticket);
    const clvPct =
      status === 'Win' || status === 'Lost'
        ? accumulatorClvPct(entry.ticket, closingQuotes)
        : null;
    if (clvPct !== null) accumulatorClvTickets += 1;

    const addTo = (tally: AccumulatorTally): void =>
      addAccumulatorTally(
        tally,
        entry.ticket,
        status,
        settlement.settledReturn,
        joint,
        fair,
        clvPct
      );

    addTo(accumulatorOverall);
    if (joint !== null) {
      const bucket =
        ACCUMULATOR_PROBABILITY_BUCKETS.find((candidate) => joint < candidate.max) ??
        ACCUMULATOR_PROBABILITY_BUCKETS[ACCUMULATOR_PROBABILITY_BUCKETS.length - 1];
      const tally = accumulatorBuckets.get(bucket.key);
      if (tally) addTo(tally);
    }
    const totalOdds = entry.ticket.totalOdds;
    if (Number.isFinite(totalOdds) && totalOdds > 1) {
      const band =
        ACCUMULATOR_ODDS_BANDS.find((candidate) => totalOdds < candidate.max) ??
        ACCUMULATOR_ODDS_BANDS[ACCUMULATOR_ODDS_BANDS.length - 1];
      addTo(ensureAccumulatorTally(accumulatorOddsBands, band.key, band.label));
    }
    const legCount = entry.ticket.legs.length;
    addTo(
      ensureAccumulatorTally(
        accumulatorLengths,
        `${legCount}-legs`,
        `${legCount} legs`
      )
    );
    for (const marketType of new Set(entry.ticket.legs.map((leg) => leg.marketType))) {
      addTo(
        ensureAccumulatorTally(
          accumulatorMarkets,
          `market:${marketType}`,
          `Market · ${marketType}`
        )
      );
    }
    for (const competition of new Set(entry.ticket.legs.map((leg) => leg.competition))) {
      addTo(
        ensureAccumulatorTally(
          accumulatorLeagues,
          `league:${competition}`,
          competition || 'Unknown league'
        )
      );
    }
  }

  const accumulatorMarketRows = accumulatorRows(accumulatorMarkets);
  const accumulatorLeagueRows = accumulatorRows(accumulatorLeagues);
  const flaggedSegments = [
    ...accumulatorMarketRows.map((row) => ({ scope: 'market', row })),
    ...accumulatorLeagueRows.map((row) => ({ scope: 'league', row })),
  ]
    .filter(
      ({ row }) =>
        row.legs >= 100 && row.avgClvPct !== null && row.avgClvPct < 0
    )
    .map(
      ({ scope, row }) =>
        `${scope} ${row.label}: ${row.legs} settled legs across ${row.settled} tickets, avg CLV ${row.avgClvPct}%`
    );

  const accumulatorRowsOut: AiAccumulatorPerformanceRow[] = [
    toAccumulatorRow('overall', 'All AI Desk accumulators', accumulatorOverall),
    ...ACCUMULATOR_PROBABILITY_BUCKETS.map((bucket) =>
      toAccumulatorRow(
        bucket.key,
        bucket.label,
        accumulatorBuckets.get(bucket.key) ?? emptyAccumulatorTally()
      )
    ),
  ];

  const rows: AiPerformanceRow[] = [
    toRow('overall', 'All AI Desk picks', overall),
    ...SCORE_BANDS.map((band) =>
      toRow(band.key, `${band.label} model score`, bandTallies.get(band.key) ?? emptyTally())
    ),
  ];

  return {
    generatedAt: new Date().toISOString(),
    fromDateIso: query.fromDateIso ?? null,
    toDateIso: query.toDateIso ?? null,
    modelVersion: query.modelVersion ?? null,
    sample: {
      snapshots,
      dates: dates.length,
      archivedPicks,
      dedupedPicks: byPick.size,
      settled: overall.decided,
      wins: overall.wins,
      losses: overall.losses,
      voids: overall.voids,
      pending,
      reconstructed,
    },
    rows,
    bySource: [
      toSourceRow('all', 'All snapshots', overall, residualAuc(edgeOutcomes.all)),
      toSourceRow('live', 'Live snapshots', live, residualAuc(edgeOutcomes.live)),
      toSourceRow(
        'reconstructed',
        'Replayed snapshots',
        replayed,
        residualAuc(edgeOutcomes.reconstructed)
      ),
    ],
    accumulators: {
      sample: {
        snapshots,
        archivedTickets,
        dedupedTickets: byAccumulator.size,
        settled: accumulatorOverall.settled,
        wins: accumulatorOverall.wins,
        losses: accumulatorOverall.losses,
        voids: accumulatorOverall.voids,
        pending: accumulatorPending,
        clvTickets: accumulatorClvTickets,
      },
      rows: accumulatorRowsOut,
      byMarket: accumulatorMarketRows,
      byLeague: accumulatorLeagueRows,
      byOddsBand: accumulatorRows(accumulatorOddsBands),
      byLegCount: accumulatorRows(accumulatorLengths),
      flaggedSegments,
    },
  };
}
