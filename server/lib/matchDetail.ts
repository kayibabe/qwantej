import type {
  AccaStrategy,
  Fixture,
  MarketOption,
} from '../../src/types/fixtures.ts';
import type { FeaturedPickSource } from '../../src/types/analytics.ts';
import type {
  GoalsIntelligence,
  MatchDetailContext,
  MatchDetailPackage,
  MatchDetailProvenance,
  MatchDetailRow,
  MatchIntelligence,
  MatchIntelligenceSide,
  OddsIntelligence,
  QualifiedPick,
  RefereeIntelligence,
  SectionAvailability,
} from '../../src/types/matchDetail.ts';
import type { MarketSelection } from '../../src/utils/marketSelection.ts';
import {
  isHalfGoalSelectionKey,
  resolveMarketSelection,
} from '../../src/utils/marketSelection.ts';
import { evaluateMarketSettlement } from '../../src/utils/accaMath.ts';
import { getXgDisplay } from '../../src/utils/modelXg.ts';
import { resolveFeaturedPick } from '../../src/utils/featuredPickSnapshot.ts';
import { buildBenchmark } from '../../src/framework/benchmark.ts';
import { DEFAULT_FRAMEWORK_CONFIG } from '../../src/framework/config.ts';
import {
  buildScorelineMatrix,
  deriveGoalDistribution,
  deriveMarketProbabilities,
} from '../../src/framework/scoreline.ts';
import type { RefereeHistorySummary } from '../../src/types/referee.ts';
import type { CardsForecast } from '../../src/types/cards.ts';
import { MIN_REFEREE_SAMPLE } from '../../src/utils/refereeRules.ts';
import { buildMatchVerdict } from '../../src/framework/matchVerdict.ts';

/**
 * Read-side package for one match.
 *
 * It joins what the app already stores: the archived fixture, its framework
 * assessment (live, or replayed from the decision log) and the scoreline
 * matrix derived from the model lambdas. Nothing is persisted here, so the
 * package cannot drift from the inputs it was built from.
 */

export interface MatchDetailOptions {
  capturedAt?: string | null;
  strategy?: AccaStrategy;
  /** Where the framework numbers came from; defaults to the fixture itself. */
  decisionSource?: MatchDetailProvenance['decisionSource'];
  /** Card history for this fixture's referee, read by the route. */
  refereeHistory?: RefereeHistorySummary | null;
  /** Card-market forecast for this fixture, computed by the route. */
  cardsForecast?: CardsForecast | null;
  /** Optional odds-movement signals keyed by market id (from odds snapshots). */
  oddsMovementByMarketId?: Record<string, { deltaPct: number; snapshots: number; fromOdds: number; toOdds: number } | null>;
}

const FT_GOAL_KEY = /^GOALS-[OU]\d/;
const GOAL_LINE = /^GOALS-[OU](\d+(?:\.\d+)?)/;

function round(value: number, digits: number): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

/**
 * Share of available points won across a W/D/L string, 0-100.
 * Returns null when the feed published no usable form.
 */
export function formRating(form: string): number | null {
  const results = form.toUpperCase().match(/[WDL]/g);
  if (!results || results.length === 0) return null;
  const points = results.reduce(
    (sum, result) => sum + (result === 'W' ? 3 : result === 'D' ? 1 : 0),
    0
  );
  return Math.round((points / (results.length * 3)) * 100);
}

function availability(available: boolean, reason: string): SectionAvailability {
  return available ? { available } : { available, reason };
}

function buildContext(fixture: Fixture): MatchDetailContext {
  return {
    fixtureId: fixture.id,
    homeTeam: fixture.homeTeam,
    awayTeam: fixture.awayTeam,
    competition: fixture.competition,
    country: fixture.country,
    round: fixture.round ?? null,
    season: fixture.leagueSeason ?? null,
    matchDate: fixture.matchDate,
    matchDateIso: fixture.matchDateIso,
    kickoffTime: fixture.kickoffTime,
    kickoffTimestamp: fixture.kickoffTimestamp ?? null,
    venue: fixture.venue,
    referee: fixture.referee ?? null,
    status: fixture.status,
    statusShort: fixture.statusShort ?? null,
    statusLong: fixture.statusLong ?? null,
    elapsed: fixture.elapsed ?? null,
    awaitingResult: fixture.awaitingResult ?? false,
    score: {
      home: fixture.score?.home ?? null,
      away: fixture.score?.away ?? null,
      halftimeHome: fixture.score?.halftimeHome ?? null,
      halftimeAway: fixture.score?.halftimeAway ?? null,
    },
  };
}

function buildRow(
  fixture: Fixture,
  market: MarketOption,
  selection: MarketSelection,
  matrixProbabilities: Record<string, number> | null,
  benchmarkBook: string | null
): MatchDetailRow {
  const framework = market.framework ?? null;
  const pFair =
    framework?.pFair ??
    (typeof market.fairProbability === 'number'
      ? market.fairProbability / 100
      : null);
  const pModel =
    framework?.pModel ?? matrixProbabilities?.[selection.key] ?? null;
  const edgePts =
    pModel !== null && pFair !== null
      ? round((pModel - pFair) * 100, 2)
      : framework?.edge !== null && framework?.edge !== undefined
        ? round(framework.edge * 100, 2)
        : null;
  const impliedPct = Number.isFinite(market.impliedProbability)
    ? market.impliedProbability
    : round((1 / market.odds) * 100, 1);

  return {
    marketId: market.id,
    selectionKey: selection.key,
    label: market.label,
    marketType: market.marketType,
    odds: market.odds,
    impliedPct,
    pFair,
    pModel,
    pUsed: framework?.pUsed ?? null,
    edgePts,
    ev: framework?.ev ?? null,
    evStress: framework?.evStress ?? null,
    confidence: framework?.confidence ?? null,
    frameworkStatus: framework?.status ?? null,
    reasonCodes: framework?.reasonCodes ?? [],
    bookmaker: market.bookmaker ?? null,
    benchmarkBook: framework?.benchmarkBook ?? benchmarkBook,
    settlement: evaluateMarketSettlement(fixture, market),
  };
}

function sideIntelligence(
  team: string,
  form: string,
  lambdaFor: number | null,
  opponentLambda: number | null,
  leaguePosition: number | null
): MatchIntelligenceSide {
  return {
    team,
    form,
    rating: formRating(form),
    lambdaFor,
    opponentLambda,
    leaguePosition,
  };
}

function buildIntelligence(fixture: Fixture): MatchIntelligence | null {
  const xg = getXgDisplay(fixture);
  const homeForm = fixture.formHome ?? '—';
  const awayForm = fixture.formAway ?? '—';
  const hasForm = homeForm !== '—' || awayForm !== '—';
  const hasPosition =
    fixture.positionHome !== null && fixture.positionHome !== undefined ||
    fixture.positionAway !== null && fixture.positionAway !== undefined;

  if (!xg && !hasForm && !hasPosition) return null;

  const source = xg?.source ?? 'none';
  return {
    home: sideIntelligence(
      fixture.homeTeam,
      homeForm,
      xg?.home ?? null,
      xg?.away ?? null,
      fixture.positionHome ?? null
    ),
    away: sideIntelligence(
      fixture.awayTeam,
      awayForm,
      xg?.away ?? null,
      xg?.home ?? null,
      fixture.positionAway ?? null
    ),
    lambdaTotal: xg ? round(xg.home + xg.away, 3) : null,
    source,
    note:
      source === 'framework'
        ? 'λ is the framework Poisson projection from archived results, not observed xG. Opponent λ is a projection, not xG against.'
        : source === 'market'
          ? 'λ is estimated from the priced 1X2 and Over/Under 2.5 markets, not observed xG.'
          : 'No model projection is stored for this fixture; form and standings only.',
  };
}

function buildGoals(
  entries: Array<{ market: MarketOption; selection: MarketSelection; row: MatchDetailRow }>,
  distribution: ReturnType<typeof deriveGoalDistribution>,
  lambdaTotal: number | null
): GoalsIntelligence | null {
  const rows = entries
    .filter((entry) => FT_GOAL_KEY.test(entry.selection.key))
    .map((entry) => entry.row)
    .sort((a, b) => {
      const lineA = Number(GOAL_LINE.exec(a.selectionKey)?.[1] ?? 0);
      const lineB = Number(GOAL_LINE.exec(b.selectionKey)?.[1] ?? 0);
      if (lineA !== lineB) return lineA - lineB;
      return a.selectionKey.includes('-O') ? -1 : 1;
    });

  if (rows.length === 0 && distribution.length === 0) return null;
  return { lambdaTotal, distribution, rows };
}

function buildReferee(
  fixture: Fixture,
  history: RefereeHistorySummary | null | undefined,
  forecast: CardsForecast | null
): RefereeIntelligence | null {
  const name = fixture.referee?.trim();
  if (!name) return null;

  const usable =
    history !== null &&
    history !== undefined &&
    history.matches >= MIN_REFEREE_SAMPLE &&
    history.cardsPerMatch !== null;

  const matches = history?.matches ?? 0;
  const note = usable
    ? `Cards per match from ${matches} archived matches. ${
        forecast
          ? 'Expected cards is the team-adjusted card model.'
          : "Expected cards is the referee's average, not a team-adjusted model."
      }`
    : matches > 0
      ? `Only ${matches} archived match(es) for this referee; ${MIN_REFEREE_SAMPLE} are needed before showing card averages.`
      : 'Card history is not captured yet: only the referee named by the feed is available.';

  return {
    name,
    coverage: usable ? 'history' : 'referee-only',
    matches: history?.matches ?? null,
    cardsPerMatch: usable ? history?.cardsPerMatch ?? null : null,
    expectedCards:
      forecast?.expectedCards ??
      (usable ? history?.cardsPerMatch ?? null : null),
    rows: [],
    note,
  };
}

function buildOdds(
  entries: Array<{ row: MatchDetailRow }>,
  marginPct: number | null,
  benchmarkBook: string | null
): OddsIntelligence | null {
  if (entries.length === 0) return null;
  return {
    marginPct,
    benchmarkBook,
    rows: entries.map((entry) => entry.row),
  };
}

const PICK_STATUS_RANK: Record<string, number> = {
  QUALIFIED: 2,
  CONDITIONAL_REVIEW: 1,
};

function buildPicks(
  entries: Array<{ market: MarketOption; row: MatchDetailRow }>,
  featuredByMarketId: Map<string, FeaturedPickSource>
): QualifiedPick[] {
  return entries
    .filter(
      (entry) =>
        !isHalfGoalSelectionKey(entry.row.selectionKey) &&
        entry.row.frameworkStatus !== null &&
        PICK_STATUS_RANK[entry.row.frameworkStatus] !== undefined
    )
    .map((entry) => ({
      ...entry.row,
      featuredSource: featuredByMarketId.get(entry.market.id) ?? null,
    }))
    .sort((a, b) => {
      const rank =
        (PICK_STATUS_RANK[b.frameworkStatus ?? ''] ?? 0) -
        (PICK_STATUS_RANK[a.frameworkStatus ?? ''] ?? 0);
      if (rank !== 0) return rank;
      const edge = (b.edgePts ?? 0) - (a.edgePts ?? 0);
      if (edge !== 0) return edge;
      return a.odds - b.odds;
    });
}

function featuredMarkets(
  fixture: Fixture,
  strategy: AccaStrategy
): Map<string, FeaturedPickSource> {
  const map = new Map<string, FeaturedPickSource>();
  for (const source of ['angle', 'cover', 'note'] as const) {
    const market = resolveFeaturedPick(fixture, strategy, source);
    if (market) map.set(market.id, source);
  }
  return map;
}

export function buildMatchDetailPackage(
  fixture: Fixture,
  options: MatchDetailOptions = {}
): MatchDetailPackage {
  const strategy = options.strategy ?? 'balanced';
  const pool = new Map<string, MarketOption>();
  for (const market of fixture.markets) pool.set(market.id, market);
  for (const market of fixture.allMarkets ?? []) pool.set(market.id, market);

  const xg = getXgDisplay(fixture);
  const modelXg = xg?.source === 'framework' ? xg : null;
  const matrix = modelXg
    ? buildScorelineMatrix(
        modelXg.home,
        modelXg.away,
        fixture.framework?.model?.rho ?? DEFAULT_FRAMEWORK_CONFIG.rho,
        DEFAULT_FRAMEWORK_CONFIG.maxGoals
      )
    : null;
  const matrixProbabilities = matrix
    ? deriveMarketProbabilities(matrix.matrix)
    : null;
  const distribution = matrix ? deriveGoalDistribution(matrix.matrix) : [];

  const prices = [...pool.values()].flatMap((market) => {
    const selection = resolveMarketSelection(market, fixture);
    return Number.isFinite(market.odds) && market.odds > 1
      ? [{ selectionKey: selection.key, odds: market.odds, bookmaker: market.bookmaker }]
      : [];
  });
  const benchmark = buildBenchmark(prices, DEFAULT_FRAMEWORK_CONFIG);
  const marginPct = Number.isFinite(benchmark.overround)
    ? round(benchmark.overround * 100, 2)
    : null;

  const entries = [...pool.values()].map((market) => {
    const selection = resolveMarketSelection(market, fixture);
    return {
      market,
      selection,
      row: buildRow(
        fixture,
        market,
        selection,
        matrixProbabilities,
        benchmark.benchmarkBook
      ),
    };
  });

  const intelligence = buildIntelligence(fixture);
  const goals = buildGoals(
    entries,
    distribution,
    xg ? round(xg.home + xg.away, 3) : null
  );
  const cards = options.cardsForecast ?? null;
  const referee = buildReferee(fixture, options.refereeHistory, cards);
  const odds = buildOdds(entries, marginPct, benchmark.benchmarkBook);
  const picks = buildPicks(entries, featuredMarkets(fixture, strategy));

  const decisionSource =
    options.decisionSource ??
    (fixture.framework
      ? 'live'
      : entries.some((entry) => entry.row.frameworkStatus !== null)
        ? 'live'
        : 'none');

  const verdict = buildMatchVerdict({
    fixture,
    rows: entries.map((entry) => entry.row),
    picks,
    decisionSource,
    generatedAt: options.capturedAt ?? fixture.pricedAt ?? null,
    oddsMovementByMarketId: options.oddsMovementByMarketId,
  });

  const provenance: MatchDetailProvenance = {
    capturedAt: options.capturedAt ?? null,
    pricedAt: fixture.pricedAt ?? null,
    priceQuality: fixture.priceQuality ?? null,
    frameworkVersion: fixture.framework?.version ?? null,
    modelVersion: fixture.framework?.modelVersion ?? null,
    decisionSource,
    strategy,
    sections: {
      intelligence: availability(
        intelligence !== null,
        'No model projection, form or standings are stored for this fixture.'
      ),
      goals: availability(
        goals !== null,
        'No full-time goal markets are priced and no model projection exists.'
      ),
      referee: availability(
        referee !== null || cards !== null,
        'The feed did not name a referee and no card history is available for this fixture.'
      ),
      odds: availability(
        odds !== null,
        'No priced markets are stored for this fixture.'
      ),
      picks: availability(
        picks.length > 0,
        'No market for this fixture carries a framework decision.'
      ),
      verdict: availability(
        true,
        'Verdict could not be computed.'
      ),
    },
  };

  return {
    fixtureId: fixture.id,
    context: buildContext(fixture),
    intelligence,
    goals,
    referee,
    cards,
    odds,
    picks,
    verdict,
    oddsMovementByMarketId: options.oddsMovementByMarketId,
    provenance,
  };
}
