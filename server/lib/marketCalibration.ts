import type { MarketCalibrationRecord } from '../../src/framework/confidence.ts';
import type { Fixture, MarketOption } from '../../src/types/fixtures.ts';
import type { LedgerFile } from '../../src/types/ledger.ts';
import {
  evaluateMarketSettlement,
  isDecidedSettlement,
  isWinningSettlement,
  marketSettlementMetrics,
} from '../../src/utils/accaMath.ts';
import {
  MIN_CALIBRATED_SEGMENT_SAMPLE,
  RESTRICTED_TICKET_KEYS,
  type CalibratedMarketLeagueEntry,
} from '../../src/utils/marketPolicy.ts';
import { resolveMarketSelection } from '../../src/utils/marketSelection.ts';
import { listArchivedSlateDates, readArchivedSlate } from './slateArchive.ts';
import { readLedger } from './ticketLedger.ts';
import { MAX_CLOSING_QUOTE_AGE_MS } from './selectionClv.ts';

/**
 * Market Brier scores from settled shadow-ledger legs.
 *
 * The model probability is captured on the leg at decision time; the outcome
 * comes from the frozen archive. Only prematch, decided legs count, and each
 * fixture/market pair is counted once so a leg repeated across strategies does
 * not masquerade as independent evidence. Absence is honest: no record means
 * the confidence layer reports calibration as unavailable, not as good.
 */

const CALIBRATION_TTL_MS = 10 * 60 * 1000;
const MAX_CALIBRATION_DATES = 240;

interface CalibrationAccumulator {
  settled: number;
  brierSum: number;
  /** Flat-stake exposure and P&L on the same settled selections. */
  stake: number;
  netPnl: number;
}

export function computeMarketCalibration(
  ledger: LedgerFile,
  fixturesById: Map<string, Fixture>
): Record<string, MarketCalibrationRecord> {
  const seen = new Set<string>();
  const accumulators = new Map<string, CalibrationAccumulator>();

  for (const ticket of ledger.tickets) {
    if (ticket.status !== 'Win' && ticket.status !== 'Lost') continue;

    for (const leg of ticket.legs) {
      if (leg.priceQuality !== 'prematch') continue;
      const fixture = fixturesById.get(leg.fixtureId);
      if (!fixture) continue;

      const outcome = evaluateMarketSettlement(fixture, {
        id: leg.marketId,
        label: leg.marketLabel,
        marketType: leg.marketType,
      });
      if (!isDecidedSettlement(outcome) || outcome === 'Void') continue;

      const pModel = leg.framework?.pModel;
      if (
        typeof pModel !== 'number' ||
        !Number.isFinite(pModel) ||
        pModel <= 0 ||
        pModel >= 1
      ) {
        continue;
      }

      const legKey = `${leg.fixtureId}:${leg.marketId}`;
      if (seen.has(legKey)) continue;
      seen.add(legKey);

      const market: MarketOption = {
        id: leg.marketId,
        marketType: leg.marketType,
        label: leg.marketLabel,
        odds: leg.odds,
        impliedProbability: leg.impliedProbability,
        rationale: leg.rationale,
      };
      const key = resolveMarketSelection(market, fixture).key;
      const accumulator = accumulators.get(key) ?? {
        settled: 0,
        brierSum: 0,
        stake: 0,
        netPnl: 0,
      };
      // A quarter-line half result is one decisive half plus one push; only
      // the decisive half carries information, and it carried half the stake.
      const weight = outcome === 'Half Win' || outcome === 'Half Loss' ? 0.5 : 1;
      const target = isWinningSettlement(outcome) ? 1 : 0;
      const metrics = marketSettlementMetrics(outcome, leg.odds);
      accumulator.settled += weight;
      accumulator.brierSum += weight * (pModel - target) ** 2;
      accumulator.stake += metrics.stake;
      accumulator.netPnl += metrics.netPnl;
      accumulators.set(key, accumulator);
    }
  }

  const calibration: Record<string, MarketCalibrationRecord> = {};
  for (const [key, accumulator] of accumulators) {
    if (accumulator.settled === 0) continue;
    calibration[key] = {
      settled: accumulator.settled,
      brier:
        Math.round((accumulator.brierSum / accumulator.settled) * 10_000) / 10_000,
      roi:
        accumulator.stake > 0
          ? Math.round((accumulator.netPnl / accumulator.stake) * 10_000) / 10_000
          : null,
    };
  }
  return calibration;
}

/**
 * Derives candidate market × league whitelist entries for the restricted
 * markets from the durable ledger.
 *
 * A segment becomes an enabled entry only when it has at least
 * MIN_CALIBRATED_SEGMENT_SAMPLE unique settled legs and a positive average
 * closing-line value over covered legs. Legs repeated across shadow strategy
 * arms are deduped by fixture/market so parallel A/B research does not inflate
 * the sample. The product whitelist stays static and empty until a review
 * copies an entry across; this function is the evidence path, not auto-enable.
 */
export function deriveRestrictedMarketLeagueWhitelist(
  ledger: LedgerFile,
  fixturesById: Map<string, Fixture>
): CalibratedMarketLeagueEntry[] {
  interface Segment {
    marketKey: string;
    league: string;
    sample: number;
    covered: number;
    clvSumPct: number;
    /** Dated observations so stability can be checked across both halves. */
    values: Array<{ dateIso: string; clvPct: number }>;
  }
  const segments = new Map<string, Segment>();
  const seen = new Set<string>();
  const restricted = new Set<string>(RESTRICTED_TICKET_KEYS);

  for (const ticket of ledger.tickets) {
    if (ticket.status !== 'Win' && ticket.status !== 'Lost') continue;
    for (const leg of ticket.legs) {
      if (leg.priceQuality !== 'prematch') continue;
      const fixture = fixturesById.get(leg.fixtureId);
      if (!fixture) continue;
      const legKey = `${leg.fixtureId}:${leg.marketId}`;
      if (seen.has(legKey)) continue;

      const market: MarketOption = {
        id: leg.marketId,
        marketType: leg.marketType,
        label: leg.marketLabel,
        odds: leg.odds,
        impliedProbability: leg.impliedProbability,
        rationale: leg.rationale,
      };
      const outcome = evaluateMarketSettlement(fixture, market);
      if (!isDecidedSettlement(outcome) || outcome === 'Void') continue;
      seen.add(legKey);

      const key = resolveMarketSelection(market, fixture).key;
      if (!restricted.has(key)) continue;

      const league = fixture.competition?.trim() ?? '';
      const segmentKey = `${key}|${league.toLowerCase()}`;
      const segment = segments.get(segmentKey) ?? {
        marketKey: key,
        league,
        sample: 0,
        covered: 0,
        clvSumPct: 0,
        values: [],
      };
      segments.set(segmentKey, segment);
      segment.sample += 1;

      if (
        typeof leg.closingOdds !== 'number' ||
        leg.closingOdds <= 1 ||
        leg.odds <= 1 ||
        !leg.placedPricedAt ||
        !leg.closingPricedAt ||
        !Number.isFinite(fixture.kickoffTimestamp)
      ) {
        continue;
      }
      const placedMs = Date.parse(leg.placedPricedAt);
      const closingMs = Date.parse(leg.closingPricedAt);
      const kickoffMs = fixture.kickoffTimestamp as number;
      if (
        !Number.isFinite(placedMs) ||
        !Number.isFinite(closingMs) ||
        placedMs >= kickoffMs ||
        closingMs < placedMs ||
        closingMs >= kickoffMs ||
        kickoffMs - closingMs > MAX_CLOSING_QUOTE_AGE_MS
      ) {
        continue;
      }
      segment.covered += 1;
      const clvPct = (leg.odds / leg.closingOdds - 1) * 100;
      segment.clvSumPct += clvPct;
      segment.values.push({ dateIso: ticket.dateIso, clvPct });
    }
  }

  return [...segments.values()]
    .filter((segment) => segment.covered > 0)
    .map((segment) => {
      const clvPct =
        Math.round((segment.clvSumPct / segment.covered) * 100) / 100;
      // Promotion needs stability, not one hot run: both halves of the
      // segment's own date range must be positive as well.
      const dates = [...new Set(segment.values.map((entry) => entry.dateIso))].sort();
      const midpoint = dates[Math.floor((dates.length - 1) / 2)] ?? '';
      const meanIn = (predicate: (entry: { dateIso: string }) => boolean) => {
        const list = segment.values.filter(predicate);
        return list.length > 0
          ? list.reduce((sum, entry) => sum + entry.clvPct, 0) / list.length
          : null;
      };
      const firstHalf = meanIn((entry) => entry.dateIso <= midpoint);
      const secondHalf = meanIn((entry) => entry.dateIso > midpoint);
      return {
        marketKey: segment.marketKey,
        league: segment.league,
        sample: segment.sample,
        clvPct,
        enabled:
          segment.sample >= MIN_CALIBRATED_SEGMENT_SAMPLE &&
          segment.covered >= MIN_CALIBRATED_SEGMENT_SAMPLE &&
          clvPct > 0 &&
          firstHalf !== null &&
          secondHalf !== null &&
          firstHalf > 0 &&
          secondHalf > 0,
      };
    })
    .sort(
      (a, b) =>
        a.marketKey.localeCompare(b.marketKey) || a.league.localeCompare(b.league)
    );
}

/** Reads the durable ledger and archive once per cache window. */
export async function loadMarketCalibration(): Promise<
  Record<string, MarketCalibrationRecord>
> {
  const [ledger, dates] = await Promise.all([
    readLedger(),
    listArchivedSlateDates(),
  ]);
  const fixturesById = new Map<string, Fixture>();

  for (const dateIso of dates.slice(0, MAX_CALIBRATION_DATES)) {
    const slate = await readArchivedSlate(dateIso);
    if (!slate) continue;
    for (const fixture of slate.fixtures) {
      if (!fixturesById.has(fixture.id)) fixturesById.set(fixture.id, fixture);
    }
  }

  return computeMarketCalibration(ledger, fixturesById);
}

interface CalibrationCache {
  builtAt: number;
  value: Record<string, MarketCalibrationRecord>;
}

let cache: CalibrationCache | null = null;
let inflight: Promise<Record<string, MarketCalibrationRecord>> | null = null;

/** Cached, single-flight view of market calibration for live assessments. */
export function getMarketCalibration(
  nowMs: number = Date.now()
): Promise<Record<string, MarketCalibrationRecord>> {
  if (cache && nowMs - cache.builtAt < CALIBRATION_TTL_MS) {
    return Promise.resolve(cache.value);
  }
  if (!inflight) {
    inflight = loadMarketCalibration()
      .then((value) => {
        cache = { builtAt: Date.now(), value };
        return value;
      })
      .finally(() => {
        inflight = null;
      });
  }
  return inflight;
}

