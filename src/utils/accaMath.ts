import type {
  AccaLeg,
  Fixture,
  MarketOption,
  MarketType,
  RecommendedPickRef,
  SettlementStatus,
} from '../types/fixtures.ts';
import { fmtMwk } from './format.ts';
import { isTicketAllowed, isTicketMarketAllowed } from './marketPolicy.ts';
import { resolveMarketSelection } from './marketSelection.ts';

export function calculateTotalOdds(legs: AccaLeg[]): number {
  if (legs.length === 0) return 0;
  const product = legs.reduce((acc, leg) => acc * leg.odds, 1);
  return Math.round(product * 100) / 100;
}

export function calculateImpliedProbability(odds: number): number {
  if (!odds || odds <= 1) return 0;
  return Math.round((1 / odds) * 1000) / 10;
}

export function calculateCombinedImpliedProbability(legs: AccaLeg[]): number {
  if (legs.length === 0) return 0;
  const totalOdds = legs.reduce((acc, leg) => acc * leg.odds, 1);
  if (totalOdds <= 0) return 0;
  return Math.round((1 / totalOdds) * 1000) / 10;
}

export function calculatePotentialReturn(stake: number, totalOdds: number): number {
  if (stake <= 0 || totalOdds <= 0) return 0;
  return Math.round(stake * totalOdds * 100) / 100;
}

export function isDecidedSettlement(
  status: SettlementStatus
): status is 'Win' | 'Half Win' | 'Lost' | 'Half Loss' | 'Void' {
  return (
    status === 'Win' ||
    status === 'Half Win' ||
    status === 'Lost' ||
    status === 'Half Loss' ||
    status === 'Void'
  );
}

export function isWinningSettlement(
  status: SettlementStatus
): status is 'Win' | 'Half Win' {
  return status === 'Win' || status === 'Half Win';
}

/**
 * Won/lost/void counts for a set of settled selections.
 *
 * A quarter-line half result counts as a win or a loss (it is half a bet each
 * way), and `Void` is its own bucket so a pushed stake never reads as a loss.
 */
export interface SettlementTally {
  won: number;
  lost: number;
  voided: number;
  live: number;
  pending: number;
  /** Selections with a final outcome: won + lost + voided. */
  decided: number;
}

export function tallySettlements(
  statuses: Iterable<SettlementStatus>
): SettlementTally {
  const tally: SettlementTally = {
    won: 0,
    lost: 0,
    voided: 0,
    live: 0,
    pending: 0,
    decided: 0,
  };
  for (const status of statuses) {
    if (status === 'Win' || status === 'Half Win') tally.won += 1;
    else if (status === 'Lost' || status === 'Half Loss') tally.lost += 1;
    else if (status === 'Void') tally.voided += 1;
    else if (status === 'Live') tally.live += 1;
    else tally.pending += 1;
  }
  tally.decided = tally.won + tally.lost + tally.voided;
  return tally;
}

export interface MarketSettlementMetrics {
  /** 1 for every final market result, including a full push. */
  settled: number;
  /** Fractional counts split out the pushed half of quarter-line results. */
  wins: number;
  losses: number;
  voids: number;
  /** Stake at risk after excluding the returned/pushed portion. */
  stake: number;
  /** Return on the risked portion only; pushed stake is excluded here too. */
  returns: number;
  /** Total cash returned, including any pushed portion. */
  settledReturn: number;
  /** P&L per the original stake; identical to `returns - stake`. */
  netPnl: number;
}

/**
 * Converts a market result into consistent flat-stake accounting.
 *
 * A quarter-line half-win is half a winning bet and half a push. Excluding the
 * pushed half from both stake and returns preserves the app's void convention
 * while producing the correct cash P&L. The same rule applies to a half-loss.
 */
export function marketSettlementMetrics(
  status: SettlementStatus,
  odds: number,
  stake = 1
): MarketSettlementMetrics {
  const zero = {
    settled: 0,
    wins: 0,
    losses: 0,
    voids: 0,
    stake: 0,
    returns: 0,
    settledReturn: 0,
    netPnl: 0,
  };
  if (!isDecidedSettlement(status)) return zero;

  const riskFraction = status === 'Half Win' || status === 'Half Loss' ? 0.5 : status === 'Void' ? 0 : 1;
  const riskedStake = stake * riskFraction;
  const returns = isWinningSettlement(status) ? riskedStake * odds : 0;
  const pushedStake = stake - riskedStake;
  return {
    settled: 1,
    wins: status === 'Win' ? 1 : status === 'Half Win' ? 0.5 : 0,
    losses: status === 'Lost' ? 1 : status === 'Half Loss' ? 0.5 : 0,
    voids: status === 'Void' ? 1 : riskFraction === 0.5 ? 0.5 : 0,
    stake: riskedStake,
    returns,
    settledReturn: returns + pushedStake,
    netPnl: returns - riskedStake,
  };
}

function settleSingleGoalLine(
  totalGoals: number,
  line: number,
  over: boolean
): 'Win' | 'Lost' | 'Void' {
  if (totalGoals === line) return 'Void';
  const won = over ? totalGoals > line : totalGoals < line;
  return won ? 'Win' : 'Lost';
}

/** Full Asian-total settlement, including integer pushes and quarter splits. */
function settleGoalLine(totalGoals: number, line: number, over: boolean): SettlementStatus {
  const hundredths = Math.round(line * 100);
  if (hundredths % 25 !== 0) {
    return settleSingleGoalLine(totalGoals, line, over);
  }

  const quarter = hundredths % 50 !== 0;
  if (!quarter) return settleSingleGoalLine(totalGoals, line, over);

  const first = settleSingleGoalLine(totalGoals, line - 0.25, over);
  const second = settleSingleGoalLine(totalGoals, line + 0.25, over);
  if (first === 'Win' && second === 'Win') return 'Win';
  if (first === 'Lost' && second === 'Lost') return 'Lost';
  if (first === 'Void' && second === 'Void') return 'Void';
  if (
    (first === 'Win' && second === 'Void') ||
    (first === 'Void' && second === 'Win')
  ) {
    return 'Half Win';
  }
  if (
    (first === 'Lost' && second === 'Void') ||
    (first === 'Void' && second === 'Lost')
  ) {
    return 'Half Loss';
  }
  return 'Pending';
}

export function evaluateMarketSettlement(
  fixture: Fixture,
  market: Pick<MarketOption, 'id' | 'label' | 'marketType'>
): SettlementStatus {
  if (fixture.status === 'Void') {
    return 'Void';
  }
  if (fixture.status === 'Scheduled') {
    return 'Pending';
  }
  if (fixture.status === 'Live') {
    return 'Live';
  }

  const home = fixture.score?.home;
  const away = fixture.score?.away;
  if (home === null || home === undefined || away === null || away === undefined) {
    return 'Pending';
  }

  const totalGoals = home + away;
  const id = market.id.toLowerCase();
  const label = market.label.toLowerCase();
  const type: MarketType = market.marketType;

  if (type === '1X2') {
    if (id.endsWith('1x2-h')) return home > away ? 'Win' : 'Lost';
    if (id.endsWith('1x2-d') || label === 'draw') return home === away ? 'Win' : 'Lost';
    if (id.endsWith('1x2-a')) return away > home ? 'Win' : 'Lost';
    if (label.includes(fixture.homeTeam.toLowerCase())) {
      return home > away ? 'Win' : 'Lost';
    }
    if (label.includes(fixture.awayTeam.toLowerCase())) {
      return away > home ? 'Win' : 'Lost';
    }
  }

  if (type === 'Double Chance') {
    if (id.endsWith('dc-1x') || label.startsWith('1x')) {
      return home >= away ? 'Win' : 'Lost';
    }
    if (id.endsWith('dc-x2') || label.startsWith('x2')) {
      return away >= home ? 'Win' : 'Lost';
    }
    if (id.endsWith('dc-12') || label.startsWith('12')) {
      return home !== away ? 'Win' : 'Lost';
    }
  }

  if (type === 'Goals') {
    const selection = resolveMarketSelection(market, fixture);
    const match = /^GOALS-(?:(1H|2H)-)?([OU])(\d+(?:\.\d+)?)$/.exec(
      selection.key
    );
    if (match) {
      const over = match[2] === 'O';
      const line = Number(match[3]);
      if (!match[1]) return settleGoalLine(totalGoals, line, over);

      const htHome = fixture.score?.halftimeHome;
      const htAway = fixture.score?.halftimeAway;
      if (
        htHome === null ||
        htHome === undefined ||
        htAway === null ||
        htAway === undefined
      ) {
        return 'Pending';
      }
      const halftimeGoals = htHome + htAway;
      if (match[1] === '1H') {
        return settleGoalLine(halftimeGoals, line, over);
      }
      return settleGoalLine(totalGoals - halftimeGoals, line, over);
    }
  }

  if (type === 'BTTS') {
    if (label.includes('no')) {
      return home === 0 || away === 0 ? 'Win' : 'Lost';
    }
    return home >= 1 && away >= 1 ? 'Win' : 'Lost';
  }

  if (type === 'Draw No Bet') {
    if (home === away) return 'Void';
    if (id.endsWith('dnb-h') || label.includes(fixture.homeTeam.toLowerCase())) {
      return home > away ? 'Win' : 'Lost';
    }
    if (id.endsWith('dnb-a') || label.includes(fixture.awayTeam.toLowerCase())) {
      return away > home ? 'Win' : 'Lost';
    }
  }

  return 'Pending';
}

export function getFixtureMatchResultSummary(fixture: Fixture): string {
  if (fixture.status === 'Void') {
    return fixture.statusLong ? `${fixture.statusLong} (Void)` : 'Void';
  }
  const h = fixture.score?.home;
  const a = fixture.score?.away;
  if (h === null || h === undefined || a === null || a === undefined) {
    if (fixture.status === 'Scheduled') {
      return fixture.awaitingResult
        ? 'Kickoff passed · Score unconfirmed by feed'
        : 'Scheduled';
    }
    return fixture.statusShort || fixture.status;
  }
  if (fixture.status === 'Live') {
    return `${h} - ${a} (${fixture.statusShort || 'Live'})`;
  }
  if (h > a) return `${h} - ${a} (${fixture.homeTeam} Win)`;
  if (a > h) return `${h} - ${a} (${fixture.awayTeam} Win)`;
  return `${h} - ${a} (Draw)`;
}

/**
 * Past-tense state for the score line. The inline score already carries the
 * numbers, so this never repeats them and never says "Win" beside a "Won" chip.
 */
export function getFixtureResultLabel(fixture: Fixture): string | null {
  if (fixture.status === 'Void') {
    return fixture.statusLong ? `${fixture.statusLong} (Void)` : 'Void';
  }
  if (fixture.status === 'Live') {
    return fixture.statusShort || 'Live';
  }
  if (fixture.status === 'Finished') {
    const home = fixture.score?.home;
    const away = fixture.score?.away;
    if (home === null || home === undefined || away === null || away === undefined) {
      return 'Finished';
    }
    if (home > away) return `${fixture.homeTeam} won`;
    if (away > home) return `${fixture.awayTeam} won`;
    return 'Draw';
  }
  if (fixture.awaitingResult) return 'Kickoff passed · score unconfirmed';
  return null;
}

export interface TicketSettlementSummary {
  status: SettlementStatus;
  effectiveOdds: number;
  settledReturn: number;
  winCount: number;
  lostCount: number;
  voidCount: number;
  pendingCount: number;
  liveCount: number;
}

export function evaluateTicketSettlement(
  legs: AccaLeg[],
  fixtures: Fixture[],
  stake: number
): TicketSettlementSummary {
  if (legs.length === 0) {
    return {
      status: 'Pending',
      effectiveOdds: 0,
      settledReturn: 0,
      winCount: 0,
      lostCount: 0,
      voidCount: 0,
      pendingCount: 0,
      liveCount: 0,
    };
  }

  const fixtureMap = new Map(fixtures.map((f) => [f.id, f]));
  let winCount = 0;
  let lostCount = 0;
  let fullLostCount = 0;
  let voidCount = 0;
  let pendingCount = 0;
  let liveCount = 0;
  let effectiveOdds = 1;

  for (const leg of legs) {
    const fixture = fixtureMap.get(leg.fixtureId);
    if (!fixture) {
      pendingCount++;
      effectiveOdds *= leg.odds;
      continue;
    }

    const legStatus = evaluateMarketSettlement(fixture, {
      id: leg.marketId,
      label: leg.marketLabel,
      marketType: leg.marketType,
    });

    if (legStatus === 'Win') {
      winCount++;
      effectiveOdds *= leg.odds;
    } else if (legStatus === 'Half Win') {
      winCount++;
      // Split the accumulator: half at the quoted odds, half at 1.00.
      effectiveOdds *= (leg.odds + 1) / 2;
    } else if (legStatus === 'Lost') {
      lostCount++;
      fullLostCount++;
      effectiveOdds *= leg.odds;
    } else if (legStatus === 'Half Loss') {
      lostCount++;
      // Half the accumulator loses; the pushed half reprices to 1.00.
      effectiveOdds *= 0.5;
    } else if (legStatus === 'Void') {
      voidCount++;
      // Void leg settles at 1.00 odds
    } else if (legStatus === 'Live') {
      liveCount++;
      effectiveOdds *= leg.odds;
    } else {
      pendingCount++;
      effectiveOdds *= leg.odds;
    }
  }

  const roundedEffectiveOdds = Math.round(effectiveOdds * 100) / 100;

  let status: SettlementStatus = 'Pending';
  let settledReturn = calculatePotentialReturn(stake, roundedEffectiveOdds);

  if (fullLostCount > 0) {
    status = 'Lost';
    settledReturn = 0;
  } else if (liveCount > 0) {
    status = 'Live';
  } else if (pendingCount > 0) {
    status = 'Pending';
  } else if (voidCount === legs.length) {
    status = 'Void';
    settledReturn = stake;
  } else if (settledReturn > stake) {
    status = 'Win';
  } else if (settledReturn < stake) {
    status = 'Lost';
  } else {
    status = 'Void';
  }

  return {
    status,
    effectiveOdds: roundedEffectiveOdds,
    settledReturn,
    winCount,
    lostCount,
    voidCount,
    pendingCount,
    liveCount,
  };
}

export interface BuildLegsFromRefsOptions {
  /**
   * Market-priced tier mode. The refs were already chosen by the tier builder
   * from de-vigged prices, so the legacy 70% fair-probability floor and
   * framework-QUALIFIED gate do not apply; only barred selections are still
   * rejected. Exact refs are required (no fallback to another market).
   */
  marketPriced?: boolean;
  /**
   * AI Desk research legs. The desk already applied the ticket policy and
   * re-evaluated framework value-rejections with its own signals, so the
   * legacy framework-QUALIFIED gate does not apply here either. Barred
   * selections and missing de-vigged prices are still refused, and exact refs
   * are required.
   */
  researchDesk?: boolean;
}

export function buildLegsFromRefs(
  fixtures: Fixture[],
  refs: RecommendedPickRef[],
  options: BuildLegsFromRefsOptions = {}
): AccaLeg[] {
  const legs: AccaLeg[] = [];
  const seenFixtures = new Set<string>();

  for (const ref of refs) {
    if (seenFixtures.has(ref.fixtureId)) continue;
    const fixture = fixtures.find((f) => f.id === ref.fixtureId);
    if (!fixture) continue;
    const pool = fixture.allMarkets ?? fixture.markets;
    const requested = pool.find((m) => m.id === ref.marketId);
    // An exact full-ladder ref must never fall back to a different board bet.
    // Only a stale/unknown ref uses the legacy board recommendation fallback.
    const market =
      requested ??
      (options.marketPriced
        ? undefined
        : fixture.markets.find((m) => m.id === fixture.recommendedPickId) ??
          fixture.markets[0]);
    if (!market) continue;
    // Cached slates follow the full fair, selection and framework-qualified
    // admission policy. Market-tier and AI-desk legs come from builders that
    // already did their own framework re-evaluation, so only the selection
    // policy and the de-vigged price floor still apply to them.
    if (options.marketPriced || options.researchDesk) {
      if (!isTicketAllowed(market, fixture)) continue;
      if (
        typeof market.fairProbability !== 'number' ||
        !Number.isFinite(market.fairProbability) ||
        market.fairProbability <= 0
      ) {
        continue;
      }
    } else {
      if (!isTicketMarketAllowed(market, fixture)) continue;
      if (market.framework?.status !== 'QUALIFIED') continue;
    }

    seenFixtures.add(fixture.id);
    legs.push({
      fixtureId: fixture.id,
      homeTeam: fixture.homeTeam,
      awayTeam: fixture.awayTeam,
      competition: fixture.competition,
      matchDate: fixture.matchDate,
      kickoffTime: fixture.kickoffTime,
      marketId: market.id,
      marketLabel: market.label,
      marketType: market.marketType,
      odds: market.odds,
      impliedProbability:
        market.impliedProbability || calculateImpliedProbability(market.odds),
      fairProbability: market.fairProbability,
      rationale: market.rationale,
      bookmaker: market.bookmaker,
      framework: market.framework,
      locked: false,
    });
  }

  return legs;
}

export function formatTicketForCopy(
  legs: AccaLeg[],
  stake: number,
  displayDate: string,
  fixtures: Fixture[] = []
): string {
  const totalOdds = calculateTotalOdds(legs);
  const potentialReturn = calculatePotentialReturn(stake, totalOdds);
  const fixtureMap = new Map(fixtures.map((f) => [f.id, f]));

  const lines = [
    `QWANTEJ ACCUMULATOR — ${displayDate}`,
    `Selections: ${legs.length} Legs | Total Odds: ${totalOdds.toFixed(2)}`,
    `Stake: ${fmtMwk(stake)} | Est. Return: ${fmtMwk(potentialReturn)}`,
    `----------------------------------------`,
    ...legs.map((leg, idx) => {
      const fixture = fixtureMap.get(leg.fixtureId);
      const dateStr = leg.matchDate ? `${leg.matchDate} · ` : '';
      const statusSuffix = fixture
        ? (() => {
            const st = evaluateMarketSettlement(fixture, {
              id: leg.marketId,
              label: leg.marketLabel,
              marketType: leg.marketType,
            });
            if (isDecidedSettlement(st)) {
              const sc =
                fixture.score?.home !== null &&
                fixture.score?.home !== undefined &&
                fixture.score?.away !== null &&
                fixture.score?.away !== undefined
                  ? ` [${fixture.score.home}-${fixture.score.away}]`
                  : '';
              return `${sc} — ${st.toUpperCase()}`;
            }
            return '';
          })()
        : '';
      const market = fixture ? (fixture.allMarkets ?? fixture.markets).find((mm) => mm.id === leg.marketId) : undefined;
      const close = market?.closingOdds;
      const clv = typeof close === 'number' && close > 1 ? Math.round((leg.odds / close - 1) * 1000) / 10 : null;
      const clvSuffix = clv === null ? '' : ` | CLV ${clv > 0 ? '+' : ''}${clv.toFixed(1)}% (${clv > 0 ? 'beat close' : clv < 0 ? 'lost to close' : 'matched'})`;
      return `${idx + 1}. ${leg.homeTeam} vs ${leg.awayTeam} (${dateStr}${leg.kickoffTime}) — ${leg.marketLabel} @ ${leg.odds.toFixed(2)}${statusSuffix}${clvSuffix}`;
    }),
  ];

  return lines.join('\n');
}
