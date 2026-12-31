import type { Fixture, MarketOption, MarketType } from '../../src/types/fixtures.ts';
import type { RawApiFixture, RawApiOddsItem } from './apiFootball.ts';
import { formatKickoffCat, formatMatchDateCat } from './time.ts';
import { getLeaguePriority } from '../../src/utils/leaguePriority.ts';
import {
  estimateGoalPairOverround,
  estimateOverround,
  stripMargin,
} from '../../src/utils/probability.ts';
/**
 * Selections that seed the fixture's headline pick and angle. Every priced line
 * the odds feed publishes is still archived in `allMarkets` and shown on the
 * card grid by default.
 */
const BOARD_MARKET_SUFFIXES = [
  '1x2-h',
  '1x2-a',
  'ou-15',
  'ou-25',
  'ou-45',
  'ou-u45',
  'btts-yes',
  'dc-1x',
  'dc-x2',
  'dnb-h',
  'dnb-a',
];

const PREFERRED_BOOKMAKER_IDS = [
  8, // Bet365
  11, // 1xBet
  16, // Unibet
  4, // Pinnacle
  7, // William Hill
  3, // Betfair
  6, // Bwin
  2, // Marathonbet
  1,
];

/** Short codes that mean the match is over for betting purposes. */
const VOID_STATUS_CODES = ['PST', 'CANC', 'ABD', 'AWD', 'WO'];
/** Short codes that mean play has started (suspended/interrupted included: they usually resume). */
const LIVE_STATUS_CODES = ['1H', 'HT', '2H', 'ET', 'BT', 'P', 'LIVE', 'SUSP', 'INT'];
const FINISHED_STATUS_CODES = ['FT', 'AET', 'PEN'];

export function mapFixtureStatus(shortCode?: string): Fixture['status'] {
  const s = (shortCode || 'NS').toUpperCase();
  if (LIVE_STATUS_CODES.includes(s)) return 'Live';
  if (FINISHED_STATUS_CODES.includes(s)) return 'Finished';
  if (VOID_STATUS_CODES.includes(s)) return 'Void';
  return 'Scheduled';
}

export function isAwaitingFeedResult(
  status: Fixture['status'],
  kickoffTimestamp: number | undefined,
  nowMs: number
): boolean {
  if (status !== 'Scheduled' || !kickoffTimestamp) return false;
  return nowMs > kickoffTimestamp + 15 * 60 * 1000;
}

export function getRawFixtureSortTier(
  raw: RawApiFixture,
  hasOdds: boolean,
  nowMs: number
): number {
  const status = mapFixtureStatus(raw.fixture?.status?.short);
  const kickoffTs = raw.fixture?.timestamp ? raw.fixture.timestamp * 1000 : undefined;
  const awaitingResult = isAwaitingFeedResult(status, kickoffTs, nowMs);

  let statusTier: number;
  if (status === 'Scheduled' && !awaitingResult) {
    statusTier = 0; // Truly upcoming
  } else if (status === 'Live') {
    statusTier = 1; // Live in-play
  } else if (status === 'Finished') {
    statusTier = 2; // Finished with official score
  } else if (status === 'Void') {
    statusTier = 3; // Postponed / Cancelled / Void
  } else {
    statusTier = 4; // Past kickoff still marked NS with no live feed coverage
  }

  return (hasOdds ? 0 : 5) + statusTier;
}

/** Upcoming first, then live, then finished, then void, then stale NS; prestige and kickoff break ties. */
export function sortRawFixtures(
  rawFixtures: RawApiFixture[],
  pricedFixtureIds: Set<number>,
  nowMs: number
): RawApiFixture[] {
  return [...rawFixtures].sort((a, b) => {
    const aTier = getRawFixtureSortTier(a, pricedFixtureIds.has(a.fixture.id), nowMs);
    const bTier = getRawFixtureSortTier(b, pricedFixtureIds.has(b.fixture.id), nowMs);
    if (aTier !== bTier) return aTier - bTier;
    const prioDiff =
      getLeaguePriority(a.league.name, a.league.country) -
      getLeaguePriority(b.league.name, b.league.country);
    if (prioDiff !== 0) return prioDiff;
    return (a.fixture.timestamp || 0) - (b.fixture.timestamp || 0);
  });
}

export function buildMarketsFromOdds(
  fixtureId: string,
  homeTeam: string,
  awayTeam: string,
  oddsEntry?: RawApiOddsItem
): {
  markets: MarketOption[];
  allMarkets: MarketOption[];
  bookmakerName?: string;
} {
  if (!oddsEntry || !Array.isArray(oddsEntry.bookmakers) || oddsEntry.bookmakers.length === 0) {
    return { markets: [], allMarkets: [] };
  }

  // Pick preferred bookmaker that offers Match Winner or multiple bets
  const sortedBookmakers = [...oddsEntry.bookmakers].sort((a, b) => {
    const idxA = PREFERRED_BOOKMAKER_IDS.indexOf(a.id);
    const idxB = PREFERRED_BOOKMAKER_IDS.indexOf(b.id);
    const rankA = idxA === -1 ? 999 : idxA;
    const rankB = idxB === -1 ? 999 : idxB;
    if (rankA !== rankB) return rankA - rankB;
    return (b.bets?.length ?? 0) - (a.bets?.length ?? 0);
  });

  const markets: MarketOption[] = [];

  const pushMarket = (
    suffix: string,
    marketType: MarketType,
    label: string,
    oddStr: string | undefined,
    rationale: string,
    bookmaker: string | undefined
  ) => {
    const num = Number(oddStr);
    if (!Number.isFinite(num) || num < 1.05 || num > 35) return;
    const odds = Math.round(num * 100) / 100;
    markets.push({
      id: `${fixtureId}-${suffix}`,
      marketType,
      label,
      odds,
      impliedProbability: Math.round((1 / odds) * 1000) / 10,
      rationale,
      bookmaker,
    });
  };

  // Collect the same bet from every bookmaker, in preference order. A single
  // book can quote only part of a ladder (Bet365 often lists just the main 2.5
  // line while 1xBet/Marathonbet list 1.5 through 5.5), so markets are
  // assembled per selection rather than copied from the first book that has
  // the family.
  type OddsBet = RawApiOddsItem['bookmakers'][number]['bets'][number];
  interface BetSource {
    bet: OddsBet;
    bookmaker: string;
  }

  const findBets = (
    betId: number,
    nameFragment: string,
    accept: (name: string) => boolean = () => true
  ): BetSource[] => {
    const sources: BetSource[] = [];
    for (const bm of sortedBookmakers) {
      // Bet ids can be reused for a different market in a bookmaker's feed.
      // Prefer the expected id only when its name agrees, then fall back to
      // the semantic name match across the bookmaker's listed markets.
      const named = (b: OddsBet) =>
        b.name.toLowerCase().includes(nameFragment) && accept(b.name);
      const bet =
        bm.bets?.find((b) => b.id === betId && named(b)) ??
        bm.bets?.find(named);
      if (bet) sources.push({ bet, bookmaker: bm.name });
    }
    return sources;
  };

  /**
   * Best price across every quoting bookmaker, not just the first preferred
   * one. Taking the top price costs nothing and raises the return on every
   * winner; the bookmaker attribution follows the price actually shown.
   */
  const findValue = (
    sources: BetSource[],
    matches: (value: string) => boolean
  ) => {
    let best: { odd: string; bookmaker: string; price: number } | undefined;
    for (const source of sources) {
      const value = source.bet.values.find((v) => matches(v.value));
      if (!value) continue;
      const price = Number(value.odd);
      if (!Number.isFinite(price)) continue;
      if (!best || price > best.price) {
        best = { odd: value.odd, bookmaker: source.bookmaker, price };
      }
    }
    return best ? { odd: best.odd, bookmaker: best.bookmaker } : undefined;
  };

  const matchWinner = findBets(1, 'match winner');
  if (matchWinner.length > 0) {
    const home = findValue(matchWinner, (value) => value === 'Home');
    const draw = findValue(matchWinner, (value) => value === 'Draw');
    const away = findValue(matchWinner, (value) => value === 'Away');
    pushMarket(
      '1x2-h',
      '1X2',
      `${homeTeam} Win`,
      home?.odd,
      `Full-time match winner backing ${homeTeam} at home.`,
      home?.bookmaker
    );
    pushMarket(
      '1x2-d',
      '1X2',
      'Draw',
      draw?.odd,
      `Level stalemate after 90 minutes.`,
      draw?.bookmaker
    );
    pushMarket(
      '1x2-a',
      '1X2',
      `${awayTeam} Win`,
      away?.odd,
      `Full-time match winner backing ${awayTeam} away.`,
      away?.bookmaker
    );
  }

  const doubleChance = findBets(12, 'double chance');
  if (doubleChance.length > 0) {
    const oneX = findValue(
      doubleChance,
      (value) => value === 'Home/Draw' || value === '1X'
    );
    const xTwo = findValue(
      doubleChance,
      (value) => value === 'Draw/Away' || value === 'X2'
    );
    const oneTwo = findValue(
      doubleChance,
      (value) =>
        value === 'Home/Away' ||
        value === '12' ||
        value.toLowerCase() === 'home or away'
    );
    pushMarket(
      'dc-1x',
      'Double Chance',
      '1X (Home or Draw)',
      oneX?.odd,
      `Covers ${homeTeam} win or draw for lower slip variance.`,
      oneX?.bookmaker
    );
    pushMarket(
      'dc-x2',
      'Double Chance',
      'X2 (Draw or Away)',
      xTwo?.odd,
      `Covers ${awayTeam} win or draw.`,
      xTwo?.bookmaker
    );
    pushMarket(
      'dc-12',
      'Double Chance',
      '12 (Home or Away)',
      oneTwo?.odd,
      `Either side to win; the draw loses.`,
      oneTwo?.bookmaker
    );
  }

  type LinePrices = {
    over?: { odd: string; bookmaker: string };
    under?: { odd: string; bookmaker: string };
  };

  /** Keeps the longer price for one side of a line across bookmakers. */
  const bestPrice = (
    current: { odd: string; bookmaker: string } | undefined,
    candidate: { odd: string; bookmaker: string }
  ): { odd: string; bookmaker: string } => {
    if (!current) return candidate;
    return Number(candidate.odd) > Number(current.odd) ? candidate : current;
  };

  /**
   * Merges one goal-line ladder across bookmakers. A line comes from the most
   * preferred bookmaker that quotes that side; another book can still supply
   * the sides or lines it omits.
   */
  const pushGoalLadder = (
    sources: BetSource[],
    periodPart: '' | '1h-' | '2h-',
    periodLabel: '' | ' (1st Half)' | ' (2nd Half)',
    periodNoun: '' | 'first-half ' | 'second-half '
  ) => {
    const lines = new Map<string, LinePrices>();
    for (const source of sources) {
      for (const value of source.bet.values) {
        const match = /^\s*(over|under)\s+(\d+(?:\.\d+)?)\s*$/i.exec(
          value.value
        );
        if (!match) continue;
        const line = Number(match[2]);
        if (!Number.isFinite(line) || line < 0.5 || line > 6.5) continue;
        const entry = lines.get(match[2]) ?? {};
        const price = { odd: value.odd, bookmaker: source.bookmaker };
        if (match[1].toLowerCase() === 'over') entry.over = bestPrice(entry.over, price);
        else entry.under = bestPrice(entry.under, price);
        lines.set(match[2], entry);
      }
    }

    for (const [line, prices] of [...lines.entries()].sort(
      (a, b) => Number(a[0]) - Number(b[0])
    )) {
      const compact = line.replace('.', '');
      if (prices.over) {
        pushMarket(
          `ou-${periodPart}${compact}`,
          'Goals',
          `Over ${line} Goals${periodLabel}`,
          prices.over.odd,
          `At least ${Number(line) + 0.5} ${periodNoun}goals scored.`,
          prices.over.bookmaker
        );
      }
      if (prices.under) {
        pushMarket(
          `ou-u${periodPart}${compact}`,
          'Goals',
          `Under ${line} Goals${periodLabel}`,
          prices.under.odd,
          `${Number(line) - 0.5} or fewer ${periodNoun}goals.`,
          prices.under.bookmaker
        );
      }
    }
  };

  // Full-time only: id 6 / 26 are first-half and second-half ladders and must
  // never be mixed into the 90-minute goal lines. They are captured into their
  // own period ids because settlement and analytics cannot treat them alike.
  const overUnder = findBets(
    5,
    'goals over/under',
    (name) => !/half/i.test(name)
  );
  pushGoalLadder(overUnder, '', '', '');

  const firstHalfOverUnder = findBets(
    6,
    'goals over/under',
    (name) => /first half|1st half/i.test(name)
  );
  pushGoalLadder(firstHalfOverUnder, '1h-', ' (1st Half)', 'first-half ');

  const secondHalfOverUnder = findBets(
    26,
    'goals over/under',
    (name) => /second half|2nd half/i.test(name)
  );
  pushGoalLadder(secondHalfOverUnder, '2h-', ' (2nd Half)', 'second-half ');

  const btts = findBets(8, 'both teams score');
  if (btts.length > 0) {
    const yes = findValue(btts, (value) => value === 'Yes');
    const no = findValue(btts, (value) => value.toLowerCase() === 'no');
    pushMarket(
      'btts-yes',
      'BTTS',
      'BTTS Yes',
      yes?.odd,
      `Both ${homeTeam} and ${awayTeam} to find the net.`,
      yes?.bookmaker
    );
    pushMarket(
      'btts-no',
      'BTTS',
      'BTTS No',
      no?.odd,
      `At least one of ${homeTeam} or ${awayTeam} to fail to score.`,
      no?.bookmaker
    );
  }

  // API-Football names its full-time two-way (draw-refunded) market
  // "Home/Away" (bet id 2) rather than "Draw No Bet". Some feeds instead use
  // the explicit market name. Never use id 13 alone: it is First Half Winner.
  const dnb = [
    ...findBets(2, 'home/away'),
    ...findBets(13, 'draw no bet'),
  ];
  if (dnb.length > 0) {
    const home = findValue(dnb, (value) => value === 'Home');
    const away = findValue(dnb, (value) => value === 'Away');
    pushMarket(
      'dnb-h',
      'Draw No Bet',
      `${homeTeam} DNB`,
      home?.odd,
      `${homeTeam} win with stake voided on a draw.`,
      home?.bookmaker
    );
    pushMarket(
      'dnb-a',
      'Draw No Bet',
      `${awayTeam} DNB`,
      away?.odd,
      `${awayTeam} win with stake voided on a draw.`,
      away?.bookmaker
    );
  }

  // Rank the pick shortlist; the card grid displays `allMarkets` by default.
  const priorityOrder = (m: MarketOption): number => {
    if (m.id.endsWith('1x2-h') || m.id.endsWith('1x2-a')) return 1;
    if (m.id.endsWith('ou-15')) return 2;
    if (m.id.endsWith('ou-25')) return 3;
    if (m.id.endsWith('btts-yes')) return 4;
    if (m.id.endsWith('dc-1x') || m.id.endsWith('dc-x2')) return 5;
    if (m.id.endsWith('dnb-h') || m.id.endsWith('dnb-a')) return 6;
    return 7;
  };

  markets.sort((a, b) => priorityOrder(a) - priorityOrder(b));
  // De-vig each ladder against its own market margin. Half-time books carry a
  // different overround from the 90-minute book, and they only have goal-line
  // pairs (no 1X2 or DNB group) to estimate it from.
  const periodOf = (market: MarketOption): '1H' | '2H' | null => {
    const suffix = market.id.replace(/^\d+-/, '');
    const match = /^ou-u?(1h|2h)-/.exec(suffix);
    return match ? (match[1].toUpperCase() as '1H' | '2H') : null;
  };
  const fullTimeMarkets = markets.filter((market) => periodOf(market) === null);
  const firstHalfMarkets = markets.filter(
    (market) => periodOf(market) === '1H'
  );
  const secondHalfMarkets = markets.filter(
    (market) => periodOf(market) === '2H'
  );
  const allMarkets = [
    ...stripMargin(fullTimeMarkets, estimateOverround(fullTimeMarkets)),
    ...stripMargin(
      firstHalfMarkets,
      estimateGoalPairOverround(firstHalfMarkets)
    ),
    ...stripMargin(
      secondHalfMarkets,
      estimateGoalPairOverround(secondHalfMarkets)
    ),
  ];
  const boardMarkets = allMarkets
    .filter((m) =>
      BOARD_MARKET_SUFFIXES.some((suffix) => m.id.endsWith(suffix))
    )
    .slice(0, 5);

  return {
    markets: boardMarkets,
    allMarkets,
    // Attribute the fixture to the book that priced its headline pick.
    bookmakerName:
      boardMarkets.find((m) => m.id === chooseRecommendedMarket(boardMarkets))
        ?.bookmaker ?? sortedBookmakers[0]?.name,
  };
}

export function chooseRecommendedMarket(markets: MarketOption[]): string {
  if (markets.length === 0) return '';
  // Within the accumulator band, prefer the highest de-vigged probability:
  // the leg record's loss per pick falls monotonically as fair chance rises.
  const bestIn = (list: MarketOption[]): MarketOption =>
    list.reduce((best, market) =>
      (market.fairProbability ?? market.impliedProbability) >
      (best.fairProbability ?? best.impliedProbability)
        ? market
        : best
    );
  const reasonable = markets.filter((m) => m.odds >= 1.18 && m.odds <= 2.35);
  return reasonable.length > 0 ? bestIn(reasonable).id : markets[0].id;
}

export function toFixture(
  raw: RawApiFixture,
  oddsEntry: RawApiOddsItem | undefined,
  requestedDate: string,
  nowMs: number
): Fixture {
  const fixtureId = String(raw.fixture.id);
  const homeTeam = raw.teams.home.name;
  const awayTeam = raw.teams.away.name;
  const { markets, allMarkets, bookmakerName } = buildMarketsFromOdds(
    fixtureId,
    homeTeam,
    awayTeam,
    oddsEntry
  );
  const recommendedPickId = chooseRecommendedMarket(markets);
  const status = mapFixtureStatus(raw.fixture?.status?.short);
  const kickoffTimestamp = raw.fixture?.timestamp
    ? raw.fixture.timestamp * 1000
    : undefined;
  const awaitingResult = isAwaitingFeedResult(status, kickoffTimestamp, nowMs);
  const kickoffTime = formatKickoffCat(raw.fixture.date);
  const venueParts = [raw.fixture.venue?.name, raw.fixture.venue?.city].filter(
    Boolean
  );
  const { matchDate, matchDateIso } = formatMatchDateCat(
    raw.fixture.date,
    requestedDate
  );
  const homeScore =
    status === 'Finished'
      ? raw.score?.fulltime?.home ?? raw.goals?.home ?? null
      : raw.goals?.home ?? null;
  const awayScore =
    status === 'Finished'
      ? raw.score?.fulltime?.away ?? raw.goals?.away ?? null
      : raw.goals?.away ?? null;
  // "Regular Season - 14" is feed vocabulary; a reader wants "Round 14".
  const round = raw.league.round ?? '';
  const roundMatch = /^Regular Season - (\d+)$/.exec(round);
  const roundPrefix = round
    ? `${roundMatch ? `Round ${roundMatch[1]}` : round} · `
    : '';
  const priceQuality: Fixture['priceQuality'] =
    markets.length === 0
      ? 'unknown'
      : status === 'Void'
        ? 'unknown'
        : status === 'Scheduled' && !awaitingResult
          ? 'prematch'
          : 'live';

  let tacticalSummary: string;
  if (awaitingResult) {
    tacticalSummary =
      markets.length > 0
        ? `${roundPrefix}Kickoff has passed (${kickoffTime}) and the data provider has not published a final score yet. The frozen ${bookmakerName || 'bookmaker'} prices stay below for reference.`
        : `${roundPrefix}Kickoff has passed (${kickoffTime}) and no final score has been published yet.`;
  } else if (status === 'Finished' && homeScore !== null && awayScore !== null) {
    tacticalSummary =
      markets.length > 0
        ? `${roundPrefix}Full-time score ${homeScore}-${awayScore}. Each market below shows its result: Win, Lost or Void.`
        : `${roundPrefix}Full-time score ${homeScore}-${awayScore}.`;
  } else if (status === 'Live' && homeScore !== null && awayScore !== null) {
    tacticalSummary =
      markets.length > 0
        ? `${roundPrefix}Live: ${raw.fixture?.status?.short || 'LIVE'} ${homeScore}-${awayScore}. Pre-match ${bookmakerName || 'bookmaker'} lines are shown below.`
        : `${roundPrefix}Live: ${raw.fixture?.status?.short || 'LIVE'} ${homeScore}-${awayScore}.`;
  } else if (status === 'Live') {
    tacticalSummary = `${roundPrefix}Live (${
      raw.fixture?.status?.short || 'LIVE'
    }) — the provider has not published the scoreline yet.`;
  } else {
    tacticalSummary =
      markets.length > 0
        ? `${roundPrefix}Pre-match prices from ${bookmakerName || 'the bookmaker'}. Open the brief for the provider's predictions, head-to-head record and team news.`
        : `${roundPrefix}No prices for this match yet. Open the brief to check predictions or team news.`;
  }

  return {
    id: fixtureId,
    homeTeam,
    awayTeam,
    competition: raw.league.name,
    country: raw.league.country,
    leagueId: raw.league.id,
    leagueSeason: raw.league.season,
    homeTeamId: raw.teams.home.id,
    awayTeamId: raw.teams.away.id,
    matchDate,
    matchDateIso,
    kickoffTime,
    kickoffTimestamp,
    awaitingResult,
    status,
    statusShort: raw.fixture?.status?.short || 'NS',
    statusLong: raw.fixture?.status?.long || undefined,
    score: {
      home: homeScore,
      away: awayScore,
      halftimeHome: raw.score?.halftime?.home ?? null,
      halftimeAway: raw.score?.halftime?.away ?? null,
    },
    venue: venueParts.join(', ') || raw.league.country,
    round: raw.league.round || undefined,
    referee: raw.fixture.referee?.trim() || undefined,
    elapsed: raw.fixture.status?.elapsed ?? null,
    formHome: '—',
    formAway: '—',
    tacticalSummary,
    recommendedPickId,
    bookmakerName,
    hasLiveOdds: markets.length > 0,
    markets,
    allMarkets,
    priceQuality,
  };
}
