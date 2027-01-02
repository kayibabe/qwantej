import type { Fixture, MarketType, SettlementStatus } from '../../src/types/fixtures.ts';
import type {
  RulebookMatch,
  RulebookMonitorDay,
  RulebookPick,
  RulebookScreenResponse,
} from '../../src/types/analytics.ts';
import type {
  CommitteeSummary,
  FamilyPromotionCriteriaMap,
  FamilyPromotionReadiness,
  PriceShoppingSummary,
  PromotionCheck,
  PromotionReadiness,
  ResearchAgentAssessment,
  ResearchAgentIssue,
  ResearchAgentName,
  ResearchAgentStatus,
  ResearchCandidate,
  ResearchMarketFamily,
  ResearchPreregistration,
  ResearchVerdict,
  RoiConfidenceInterval,
  RulebookResearchReport,
  ShadowBucketStats,
  ShadowSummary,
  SurfaceTruth,
} from '../../src/types/rulebookResearch.ts';
import type {
  LockedRuleLeg,
  LockedRulesDaySummary,
  LockedRulesMonitorResponse,
} from './lockedRulesMonitor.ts';
import { LOCKED_RULES_VERSION } from './lockedRulesMonitor.ts';
import { RULEBOOK_VERSION } from './rulebook.ts';
import { resolveMarketSelection } from '../../src/utils/marketSelection.ts';

const RESEARCH_VERSION = 'rb-research-2027-01-02-v2';

export const PREREGISTRATION_ID = 'rb-research-prereg-2027-01-02-v1';
export const PREREGISTRATION_LOCKED_AT = '2027-01-02T00:00:00.000Z';

export const RESEARCH_MARKET_FAMILIES: ResearchMarketFamily[] = [
  'goals-ft',
  'goals-2h',
  'double-chance',
  'other',
];

export const MARKET_FAMILY_LABELS: Record<ResearchMarketFamily, string> = {
  'goals-ft': 'Full-time goals',
  'goals-2h': 'Second-half goals',
  'double-chance': 'Double chance',
  other: 'Other markets',
};

export const PROMOTION_CRITERIA = {
  minSnapshotDates: 14,
  minSettledApproved: 100,
  minApprovedRoiPct: 1,
  minApprovedEdgeGapPts: 1,
  bootstrapIterations: 2000,
  bootstrapSeed: 20270102,
} as const;

/**
 * Pre-registered, per-family promotion thresholds. A family only promotes on
 * its own settled shadow evidence: sample size, positive ROI, edge over the
 * current-price break-even, a positive lower bootstrap bound and non-negative
 * closing-line value. Values are locked before forward snapshots accrue.
 */
export const FAMILY_PROMOTION_CRITERIA: FamilyPromotionCriteriaMap = {
  'goals-ft': {
    label: MARKET_FAMILY_LABELS['goals-ft'],
    minSettled: 100,
    minRoiPct: 1,
    minEdgeGapPts: 1,
    minRoiCiLowPct: 0,
    minClvSamples: 50,
    minAvgClvPct: 0,
  },
  'goals-2h': {
    label: MARKET_FAMILY_LABELS['goals-2h'],
    minSettled: 150,
    minRoiPct: 2,
    minEdgeGapPts: 2,
    minRoiCiLowPct: 0,
    minClvSamples: 75,
    minAvgClvPct: 0,
  },
  'double-chance': {
    label: MARKET_FAMILY_LABELS['double-chance'],
    minSettled: 150,
    minRoiPct: 1,
    minEdgeGapPts: 1,
    minRoiCiLowPct: 0,
    minClvSamples: 75,
    minAvgClvPct: 0,
  },
  other: {
    label: MARKET_FAMILY_LABELS.other,
    minSettled: 200,
    minRoiPct: 2.5,
    minEdgeGapPts: 2.5,
    minRoiCiLowPct: 0,
    minClvSamples: 100,
    minAvgClvPct: 0,
  },
};

export const PRIMARY_PROMOTION_METRIC = {
  id: 'approved-roi-ci95-low',
  label: 'Approved shadow ROI 95% cluster-bootstrap lower bound',
  definition:
    'Flat 1u shadow ledger with voids excluded from denominators and half results weighted at 0.5 stake. Settled matchdays are resampled as clusters with replacement (2,000 iterations, fixed seed 20270102); per-draw ROI = sum(P&L) / sum(staked) * 100 and the reported value is the 2.5th percentile.',
  rule: 'For each active market family, the lower bound must be at or above that family threshold (0.0%) once the family reaches its pre-registered settled sample and capture-day minimum.',
} as const;

const round = (value: number, digits: number): number => {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
};

const pct = (value: number | null): string =>
  value === null || !Number.isFinite(value) ? '—' : `${value.toFixed(1)}%`;

function verdictRank(verdict: ResearchVerdict): number {
  return verdict === 'approve' ? 0 : verdict === 'watch' ? 1 : 2;
}

export function isSettledStatus(status: SettlementStatus): boolean {
  return status === 'Win' || status === 'Half Win' || status === 'Lost' || status === 'Half Loss';
}

export function isWinStatus(status: SettlementStatus): boolean {
  return status === 'Win' || status === 'Half Win';
}

export function isLossStatus(status: SettlementStatus): boolean {
  return status === 'Lost' || status === 'Half Loss';
}

/** Classifies a selection into the pre-registered market families. */
export function classifyMarketFamily(input: {
  selectionKey?: string | null;
  selectionLabel?: string | null;
  marketType?: MarketType | string | null;
}): ResearchMarketFamily {
  const key = (input.selectionKey ?? '').toUpperCase();
  const label = (input.selectionLabel ?? '').toLowerCase();
  const marketType = input.marketType ?? '';
  const secondHalf =
    key.includes('2H') ||
    key.includes('2ND-HALF') ||
    /\b2h\b/.test(label) ||
    label.includes('2nd half') ||
    label.includes('second half');
  const isGoals =
    marketType === 'Goals' ||
    key.startsWith('GOALS') ||
    label.includes('goals');
  if (secondHalf && isGoals) return 'goals-2h';
  if (isGoals) return 'goals-ft';
  if (
    marketType === 'Double Chance' ||
    key.startsWith('DC') ||
    label.includes('double chance')
  ) {
    return 'double-chance';
  }
  return 'other';
}

/** Closing-line value in percent: positive when the captured price beat the close. */
export function computeClvPct(
  odds: number | null | undefined,
  closingOdds: number | null | undefined
): number | null {
  if (
    typeof odds !== 'number' ||
    typeof closingOdds !== 'number' ||
    !Number.isFinite(odds) ||
    !Number.isFinite(closingOdds) ||
    odds <= 1 ||
    closingOdds <= 1
  ) {
    return null;
  }
  return round((odds / closingOdds - 1) * 100, 2);
}

/** Gap between the captured price and the best available price, in percent. */
export function computePriceShoppingPct(
  capturedOdds: number | null | undefined,
  bestAvailableOdds: number | null | undefined
): number | null {
  if (
    typeof capturedOdds !== 'number' ||
    typeof bestAvailableOdds !== 'number' ||
    !Number.isFinite(capturedOdds) ||
    !Number.isFinite(bestAvailableOdds) ||
    capturedOdds <= 1 ||
    bestAvailableOdds <= 1
  ) {
    return null;
  }
  if (bestAvailableOdds <= capturedOdds) return 0;
  return round((bestAvailableOdds / capturedOdds - 1) * 100, 2);
}

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface RoiCluster {
  key: string;
  stake: number;
  pnl: number;
}

/**
 * Deterministic day-clustered bootstrap for shadow ROI.
 *
 * Whole matchdays are the resampled unit so same-day picks stay correlated.
 * A cluster must have risked stake (settled or half-settled legs); void-only
 * days carry no ROI information and are skipped.
 */
export function clusterBootstrapRoi(
  clusters: RoiCluster[],
  options: { iterations?: number; confidence?: number; seed?: number } = {}
): RoiConfidenceInterval | null {
  const usable = clusters.filter(
    (cluster) =>
      Number.isFinite(cluster.stake) &&
      Number.isFinite(cluster.pnl) &&
      cluster.stake > 0
  );
  if (usable.length < 2) return null;
  const iterations = Math.max(1, Math.floor(options.iterations ?? PROMOTION_CRITERIA.bootstrapIterations));
  const confidence = options.confidence ?? 0.95;
  const seed = options.seed ?? PROMOTION_CRITERIA.bootstrapSeed;
  const random = mulberry32(seed);
  const rois: number[] = [];
  for (let iteration = 0; iteration < iterations; iteration += 1) {
    let stake = 0;
    let pnl = 0;
    for (let draw = 0; draw < usable.length; draw += 1) {
      const cluster = usable[Math.floor(random() * usable.length)];
      stake += cluster.stake;
      pnl += cluster.pnl;
    }
    rois.push(stake > 0 ? (pnl / stake) * 100 : 0);
  }
  rois.sort((a, b) => a - b);
  const alpha = Math.max(0, Math.min(1, 1 - confidence));
  const lowIndex = Math.max(0, Math.min(iterations - 1, Math.floor((iterations - 1) * (alpha / 2))));
  const highIndex = Math.max(0, Math.min(iterations - 1, Math.floor((iterations - 1) * (1 - alpha / 2))));
  return {
    lowPct: round(rois[lowIndex], 2),
    highPct: round(rois[highIndex], 2),
    confidence,
    iterations,
    clusters: usable.length,
    seed,
  };
}

export interface ResearchClosingQuote {
  closingOdds: number;
  closingPricedAt?: string;
}

export interface ResearchMarketContext {
  fixtures?: Fixture[];
  closingQuotes?: Map<string, ResearchClosingQuote>;
}

/**
 * Joins a candidate to its fixture market quotes. The captured price stays the
 * one used for profit truth; the best available quote is recorded alongside so
 * a lagging price can be measured without silently upgrading the ledger.
 */
export function applyMarketContextToCandidate(
  candidate: ResearchCandidate,
  fixture: Fixture | undefined,
  closingQuotes?: Map<string, ResearchClosingQuote>
): ResearchCandidate {
  const markets = fixture ? (fixture.allMarkets ?? fixture.markets ?? []) : [];
  const selectionMatches = fixture
    ? markets.filter((market) => {
        if (typeof market.odds !== 'number' || !Number.isFinite(market.odds) || market.odds <= 1) {
          return false;
        }
        return resolveMarketSelection(market, fixture).key === candidate.selectionKey;
      })
    : [];
  const matched =
    (candidate.marketId
      ? markets.find((market) => market.id === candidate.marketId)
      : undefined) ??
    selectionMatches[0];
  const marketId = candidate.marketId ?? matched?.id ?? null;
  const bookmaker =
    candidate.bookmaker ?? matched?.bookmaker ?? fixture?.bookmakerName ?? null;
  const family = classifyMarketFamily({
    selectionKey: candidate.selectionKey,
    selectionLabel: candidate.selectionLabel,
    marketType: candidate.marketType,
  });

  let bestOdds: number | null =
    typeof candidate.odds === 'number' && Number.isFinite(candidate.odds) && candidate.odds > 1
      ? candidate.odds
      : null;
  let bestBookmaker: string | null = bestOdds !== null ? bookmaker : null;
  for (const market of selectionMatches) {
    if (market.odds > (bestOdds ?? 0)) {
      bestOdds = market.odds;
      bestBookmaker = market.bookmaker ?? null;
    } else if (market.odds === bestOdds && !bestBookmaker) {
      bestBookmaker = market.bookmaker ?? null;
    }
  }
  const bestAvailableOdds = bestOdds !== null ? round(bestOdds, 2) : null;
  const priceShoppingPct = computePriceShoppingPct(candidate.odds, bestAvailableOdds);

  let closingOdds =
    typeof candidate.closingOdds === 'number' &&
    Number.isFinite(candidate.closingOdds) &&
    candidate.closingOdds > 1
      ? candidate.closingOdds
      : null;
  let closingPricedAt = candidate.closingPricedAt ?? null;
  if (closingQuotes && marketId) {
    const quote = closingQuotes.get(`${candidate.fixtureId}:${marketId}`);
    if (quote && Number.isFinite(quote.closingOdds) && quote.closingOdds > 1) {
      closingOdds = quote.closingOdds;
      closingPricedAt = quote.closingPricedAt ?? closingPricedAt;
    }
  }
  if (
    closingOdds === null &&
    matched &&
    typeof matched.closingOdds === 'number' &&
    Number.isFinite(matched.closingOdds) &&
    matched.closingOdds > 1
  ) {
    closingOdds = matched.closingOdds;
    closingPricedAt = matched.closingPricedAt ?? null;
  }

  return {
    ...candidate,
    marketFamily: family,
    marketId,
    bookmaker,
    bestAvailableOdds,
    bestAvailableBookmaker: bestBookmaker,
    priceShoppingPct,
    closingOdds,
    closingPricedAt,
    clvPct: computeClvPct(candidate.odds, closingOdds),
  };
}

export function summarizePriceShopping(
  items: Array<
    Pick<ResearchCandidate, 'odds' | 'bestAvailableOdds' | 'priceShoppingPct'>
  >
): PriceShoppingSummary {
  const gaps: number[] = [];
  for (const item of items) {
    if (
      typeof item.odds !== 'number' ||
      !Number.isFinite(item.odds) ||
      item.odds <= 1 ||
      typeof item.bestAvailableOdds !== 'number' ||
      !Number.isFinite(item.bestAvailableOdds) ||
      item.bestAvailableOdds <= 1
    ) {
      continue;
    }
    const gap =
      typeof item.priceShoppingPct === 'number' && Number.isFinite(item.priceShoppingPct)
        ? Math.max(0, item.priceShoppingPct)
        : computePriceShoppingPct(item.odds, item.bestAvailableOdds);
    if (gap !== null) gaps.push(gap);
  }
  if (gaps.length === 0) {
    return { samples: 0, avgGapPct: null, atBestPct: null };
  }
  const total = gaps.reduce((sum, value) => sum + value, 0);
  const atBest = gaps.filter((value) => value <= 0.005).length;
  return {
    samples: gaps.length,
    avgGapPct: round(total / gaps.length, 2),
    atBestPct: round((atBest / gaps.length) * 100, 1),
  };
}

/** Risked stake and net P&L for one flat 1-unit selection. */
export function stakeAndPnl(
  item: Pick<ResearchCandidate, 'status' | 'odds' | 'payoutPerUnit'>
): { stake: number; pnl: number } {
  switch (item.status) {
    case 'Win':
      return { stake: 1, pnl: (item.payoutPerUnit ?? item.odds) - 1 };
    case 'Half Win':
      return { stake: 0.5, pnl: (item.payoutPerUnit ?? item.odds * 0.5) - 0.5 };
    case 'Lost':
      return { stake: 1, pnl: -1 };
    case 'Half Loss':
      return { stake: 0.5, pnl: -0.5 };
    default:
      // Void returns the stake (0 P&L); pending/live have no outcome yet.
      return { stake: 0, pnl: 0 };
  }
}

/**
 * Flat one-unit surface summary from decided candidate rows.
 *
 * Voids return their stake and stay out of hit-rate/ROI denominators, and
 * quarter-line half results weight the risked stake at 0.5.
 */
export type ResearchTruthInput = Pick<
  ResearchCandidate,
  'status' | 'odds' | 'payoutPerUnit'
> &
  Partial<Pick<ResearchCandidate, 'closingOdds' | 'closingPricedAt' | 'clvPct'>>;

export function summarizeCandidates(
  items: ResearchTruthInput[],
  key: string,
  label: string
): SurfaceTruth {
  const decided = items.filter((item) => isSettledStatus(item.status));
  const wins = decided.filter((item) => isWinStatus(item.status)).length;
  const losses = decided.filter((item) => isLossStatus(item.status)).length;
  const voids = items.filter((item) => item.status === 'Void').length;
  const { stake, pnl } = items.reduce(
    (total, item) => {
      const row = stakeAndPnl(item);
      return { stake: total.stake + row.stake, pnl: total.pnl + row.pnl };
    },
    { stake: 0, pnl: 0 }
  );
  const avgOdds = decided.length > 0
    ? decided.reduce((total, item) => total + item.odds, 0) / decided.length
    : null;
  const hitRate = decided.length > 0 ? (wins / decided.length) * 100 : null;
  const breakEvenHitRate = avgOdds && avgOdds > 1 ? (1 / avgOdds) * 100 : null;
  const edgeGapPts = hitRate !== null && breakEvenHitRate !== null
    ? hitRate - breakEvenHitRate
    : null;
  const roi = stake > 0 ? (pnl / stake) * 100 : null;
  const clvValues = items
    .map((item) => {
      if (typeof item.clvPct === 'number' && Number.isFinite(item.clvPct)) {
        return item.clvPct;
      }
      return computeClvPct(item.odds, item.closingOdds);
    })
    .filter((value): value is number => value !== null);
  const avgClvPct = clvValues.length > 0
    ? clvValues.reduce((sum, value) => sum + value, 0) / clvValues.length
    : null;
  const verdict: SurfaceTruth['verdict'] =
    decided.length === 0
      ? 'no-sample'
      : roi !== null && roi > 0 && edgeGapPts !== null && edgeGapPts > 0
        ? 'positive'
        : 'negative';
  return {
    key,
    label,
    picks: items.length,
    settled: decided.length,
    wins,
    losses,
    voids,
    pending: Math.max(0, items.length - decided.length - voids),
    hitRate: hitRate === null ? null : round(hitRate, 1),
    avgOdds: avgOdds === null ? null : round(avgOdds, 2),
    breakEvenHitRate: breakEvenHitRate === null ? null : round(breakEvenHitRate, 1),
    edgeGapPts: edgeGapPts === null ? null : round(edgeGapPts, 1),
    roi: roi === null ? null : round(roi, 1),
    pnl: round(pnl, 2),
    clvSamples: clvValues.length,
    avgClvPct: avgClvPct === null ? null : round(avgClvPct, 2),
    roiCi95: null,
    verdict,
  };
}

export interface DatedCandidate {
  dateIso: string;
  candidate: ResearchCandidate;
}

/** Summarises dated shadow candidates and attaches the day-cluster ROI CI. */
export function summarizeDatedCandidates(
  entries: DatedCandidate[],
  key: string,
  label: string
): SurfaceTruth {
  const surface = summarizeCandidates(entries.map((entry) => entry.candidate), key, label);
  const byDate = new Map<string, { stake: number; pnl: number }>();
  for (const entry of entries) {
    const row = stakeAndPnl(entry.candidate);
    if (row.stake <= 0) continue;
    const total = byDate.get(entry.dateIso) ?? { stake: 0, pnl: 0 };
    total.stake += row.stake;
    total.pnl += row.pnl;
    byDate.set(entry.dateIso, total);
  }
  const clusters = [...byDate.entries()].map(([clusterKey, value]) => ({
    key: clusterKey,
    stake: value.stake,
    pnl: value.pnl,
  }));
  return { ...surface, roiCi95: clusterBootstrapRoi(clusters) };
}

/** Empty stats helper shared by the store and promotion fallbacks. */
export function emptyShadowBucketStats(
  keyPrefix = 'shadow',
  labelPrefix = 'Shadow'
): ShadowBucketStats {
  const make = (verdict: string, label: string) =>
    summarizeCandidates([], `${keyPrefix}:${verdict}`, label);
  return {
    approve: make('approve', `${labelPrefix} approved`),
    watch: make('watch', `${labelPrefix} watch`),
    veto: make('veto', `${labelPrefix} veto`),
    all: make('all', `${labelPrefix} all candidates`),
  };
}

/** Converts an existing archived monitor day into the same profit-truth shape. */
export function surfaceFromMonitorDay(
  day: {
    picks: number;
    settled: number;
    wins: number;
    losses: number;
    hitRate: number | null;
    avgOdds: number | null;
    roi: number | null;
    pnl: number;
    pending?: number;
  },
  key: string,
  label: string
): SurfaceTruth {
  const breakEvenHitRate = day.avgOdds && day.avgOdds > 1 ? (1 / day.avgOdds) * 100 : null;
  const edgeGapPts = day.hitRate !== null && breakEvenHitRate !== null
    ? day.hitRate - breakEvenHitRate
    : null;
  const verdict: SurfaceTruth['verdict'] =
    day.settled === 0
      ? 'no-sample'
      : day.roi !== null && day.roi > 0 && edgeGapPts !== null && edgeGapPts > 0
        ? 'positive'
        : 'negative';
  return {
    key,
    label,
    picks: day.picks,
    settled: day.settled,
    wins: day.wins,
    losses: day.losses,
    voids: 0,
    pending: day.pending ?? Math.max(0, day.picks - day.settled),
    hitRate: day.hitRate === null ? null : round(day.hitRate, 1),
    avgOdds: day.avgOdds === null ? null : round(day.avgOdds, 2),
    breakEvenHitRate: breakEvenHitRate === null ? null : round(breakEvenHitRate, 1),
    edgeGapPts: edgeGapPts === null ? null : round(edgeGapPts, 1),
    roi: day.roi === null ? null : round(day.roi, 1),
    pnl: round(day.pnl, 2),
    clvSamples: 0,
    avgClvPct: null,
    roiCi95: null,
    verdict,
  };
}

function assess(
  agent: ResearchAgentName,
  label: string,
  issues: ResearchAgentIssue[]
): ResearchAgentAssessment {
  const seen = new Set<string>();
  const unique = issues.filter((issue) => {
    const key = `${issue.severity}:${issue.code}:${issue.detail}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  const status: ResearchAgentStatus = unique.some((issue) => issue.severity === 'fail')
    ? 'fail'
    : unique.some((issue) => issue.severity === 'warn')
      ? 'warn'
      : 'pass';
  return { agent, label, status, issues: unique };
}

function leagueRisk(competition: string): 'friendly' | 'small-volatile' | 'youth-reserve' | null {
  const c = (competition || '').toLowerCase();
  if (c.includes('friendl')) return 'friendly';
  if (c === 'pro league') return 'small-volatile';
  if (/\bu\d{2}\b/.test(c) || c.includes('youth') || c.includes('reserve') || c.includes('development') || /\b b$/.test(c)) {
    return 'youth-reserve';
  }
  return null;
}

export interface AgentEvaluationContext {
  fixedRulesSettled: number;
  fixedRulesRoi: number | null;
}

function hasSource(candidate: ResearchCandidate, source: ResearchCandidate['sources'][number]): boolean {
  return candidate.sources.includes(source);
}

const XG_REQUIRED_RULE_KEYS = new Set([
  'GOALS-O1.5',
  'GOALS-U4.5',
  'DC-12',
  'GOALS-2H-O0.5',
]);

/** Data-quality agent: fails closed when the price or a required xG input is missing. */
export function assessDataQuality(candidate: ResearchCandidate): ResearchAgentAssessment {
  const issues: ResearchAgentIssue[] = [];
  if (!Number.isFinite(candidate.odds) || candidate.odds <= 1) {
    issues.push({ code: 'INVALID_ODDS', severity: 'fail', detail: `Price ${candidate.odds} is not a valid decimal odd.` });
  }
  const needsXg =
    candidate.sources.includes('Fixed rules') ||
    XG_REQUIRED_RULE_KEYS.has(candidate.selectionKey);
  if (
    needsXg &&
    (candidate.totalXg === null || candidate.totalXg === undefined || !Number.isFinite(candidate.totalXg))
  ) {
    issues.push({ code: 'MISSING_XG', severity: 'fail', detail: 'xG context is missing for a rule that requires it; the gate fails closed.' });
  }
  if (!candidate.kickoffTime) {
    issues.push({ code: 'MISSING_KICKOFF', severity: 'warn', detail: 'Kickoff time is missing.' });
  }
  return assess('data', 'Data quality', issues);
}

/** Pricing agent: requires price-aware edge, not hit rate alone. */
export function assessPricing(candidate: ResearchCandidate): ResearchAgentAssessment {
  const issues: ResearchAgentIssue[] = [];

  if (hasSource(candidate, 'Daily stats screen')) {
    const priceBreakEven = Number.isFinite(candidate.odds) && candidate.odds > 1
      ? 100 / candidate.odds
      : null;
    if (candidate.histHit === null || priceBreakEven === null) {
      issues.push({
        code: 'NO_PRICE_SIGNAL',
        severity: 'fail',
        detail: 'No historical hit rate or current price break-even available for this rule pick.',
      });
    } else {
      const edge = candidate.histHit - priceBreakEven;
      if (edge <= 0) {
        issues.push({
          code: 'NEGATIVE_EDGE',
          severity: 'fail',
          detail: `Historical hit ${pct(candidate.histHit)} is below the ${pct(priceBreakEven)} break-even at price ${candidate.odds.toFixed(2)} (${edge.toFixed(1)}pp).`,
        });
      } else if (edge < 2) {
        issues.push({
          code: 'THIN_EDGE',
          severity: 'warn',
          detail: `Historical edge is only +${edge.toFixed(1)}pp over the break-even at price ${candidate.odds.toFixed(2)}.`,
        });
      }
    }
  }

  if (hasSource(candidate, 'Fixed rules')) {
    const missingEdge = candidate.fwEdge === null || candidate.fwEdge === undefined;
    const missingEv = candidate.fwEv === null || candidate.fwEv === undefined;
    if (missingEdge || missingEv) {
      issues.push({
        code: 'NO_PRICE_SIGNAL',
        severity: 'fail',
        detail: `Framework price signal unavailable (${candidate.fwStatus ?? 'NO_DECISION'}).`,
      });
    } else {
      if (candidate.fwEdge !== null && candidate.fwEdge <= 0) {
        issues.push({
          code: 'NEGATIVE_FRAMEWORK_EDGE',
          severity: 'fail',
          detail: `Framework edge is ${(candidate.fwEdge * 100).toFixed(1)}pp (must be > 0).`,
        });
      }
      if (candidate.fwEv !== null && candidate.fwEv <= 0) {
        issues.push({
          code: 'NEGATIVE_EV',
          severity: 'fail',
          detail: `Framework EV is ${(candidate.fwEv * 100).toFixed(1)}% (must be > 0).`,
        });
      }
    }
  }

  return assess('pricing', 'Pricing (edge vs price)', issues);
}

/** Red-team critic: blocks known volatility and dead-attack profiles. */
export function assessCritic(candidate: ResearchCandidate): ResearchAgentAssessment {
  const issues: ResearchAgentIssue[] = [];
  const risk = leagueRisk(candidate.competition);
  if (risk === 'friendly') {
    issues.push({ code: 'FRIENDLY', severity: 'fail', detail: 'Friendly match: teams and intensity are unreliable.' });
  } else if (risk === 'youth-reserve') {
    issues.push({ code: 'YOUTH_RESERVE', severity: 'fail', detail: 'Youth/reserve/B-team competition is high variance.' });
  } else if (risk === 'small-volatile') {
    issues.push({ code: 'SMALL_VOLATILE', severity: 'fail', detail: 'Small volatile league flagged by the risk guard.' });
  }

  const label = `${candidate.selectionLabel} ${candidate.selectionKey}`.toLowerCase();
  const isUnder = label.includes('under') || /(^|[^a-z])u\d/.test(candidate.selectionKey.toLowerCase());
  if (candidate.totalXg !== null && Number.isFinite(candidate.totalXg)) {
    if (!isUnder && candidate.totalXg < 2.0) {
      issues.push({ code: 'LOW_TOTAL_XG', severity: 'fail', detail: `Total xG ${candidate.totalXg.toFixed(2)} is below the 2.0 floor for an over/draw-avoidance leg.` });
    }
    if (isUnder && candidate.totalXg > 3.8) {
      issues.push({ code: 'HIGH_TOTAL_XG', severity: 'fail', detail: `Total xG ${candidate.totalXg.toFixed(2)} is above the 3.8 blowout ceiling for an under leg.` });
    }
  }
  if (!isUnder && candidate.minXg !== null && candidate.minXg < 0.6) {
    issues.push({ code: 'WEAK_ATTACK', severity: 'fail', detail: `Weak side xG ${candidate.minXg.toFixed(2)} is below 0.60.` });
  }
  if (
    !isUnder &&
    candidate.xgGap !== null &&
    candidate.minXg !== null &&
    candidate.xgGap >= 1.5 &&
    candidate.minXg < 0.9
  ) {
    issues.push({ code: 'MISMATCH_DEAD_SIDE', severity: 'fail', detail: 'Large mismatch with a dead-side attack.' });
  }
  if (candidate.odds >= 2.0) {
    issues.push({ code: 'HIGH_ODDS_VARIANCE', severity: 'warn', detail: `Price ${candidate.odds.toFixed(2)} is outside the low-variance rule window.` });
  }
  if (label.includes('2h') || label.includes('2nd half') || label.includes('second half')) {
    issues.push({ code: 'SECOND_HALF_VARIANCE', severity: 'warn', detail: 'Second-half markets carry extra variance.' });
  }
  return assess('critic', 'Red-team critic', issues);
}

/** Calibration agent: flags thin samples and historically negative rules. */
export function assessCalibration(
  candidate: ResearchCandidate,
  context: AgentEvaluationContext
): ResearchAgentAssessment {
  const issues: ResearchAgentIssue[] = [];
  if (hasSource(candidate, 'Daily stats screen')) {
    if (candidate.histPicks !== null) {
      if (candidate.histPicks < 200) {
        issues.push({ code: 'THIN_SAMPLE', severity: 'fail', detail: `Only ${candidate.histPicks} historical picks; minimum 200.` });
      } else if (candidate.histPicks < 300) {
        issues.push({ code: 'THIN_SAMPLE', severity: 'warn', detail: `Only ${candidate.histPicks} historical picks; below the 300 comfort bar.` });
      }
    }
    if (candidate.histRoi !== null && candidate.histRoi < 0) {
      issues.push({ code: 'NEGATIVE_HISTORICAL_ROI', severity: 'warn', detail: `Rule history ROI is ${candidate.histRoi.toFixed(1)}%.` });
    }
  }
  if (hasSource(candidate, 'Fixed rules')) {
    if (context.fixedRulesSettled < 200) {
      issues.push({
        code: 'THIN_FIXED_SAMPLE',
        severity: 'fail',
        detail: `Fixed-rules history has only ${context.fixedRulesSettled} settled legs.`,
      });
    } else if (context.fixedRulesSettled < 500) {
      issues.push({
        code: 'THIN_FIXED_SAMPLE',
        severity: 'warn',
        detail: `Fixed-rules history has ${context.fixedRulesSettled} settled legs.`,
      });
    }
    if (context.fixedRulesRoi !== null && context.fixedRulesRoi < 0) {
      issues.push({
        code: 'NEGATIVE_HISTORICAL_ROI',
        severity: 'warn',
        detail: `Fixed-rules history ROI is ${context.fixedRulesRoi.toFixed(1)}%.`,
      });
    }
  }
  return assess('calibration', 'Calibration & sample', issues);
}

/** Portfolio agent: blocks correlated same-match stacks and league concentration. */
export function assessPortfolio(
  candidates: ResearchCandidate[]
): { byKey: Map<string, ResearchAgentAssessment>; findings: string[] } {
  const byKey = new Map<string, ResearchAgentAssessment>();
  const findings: string[] = [];
  const seenFixture = new Map<string, number>();
  const seenLeague = new Map<string, number>();

  for (const candidate of candidates) {
    const fixtureCount = (seenFixture.get(candidate.fixtureId) ?? 0) + 1;
    seenFixture.set(candidate.fixtureId, fixtureCount);
    const leagueCount = (seenLeague.get(candidate.competition) ?? 0) + 1;
    seenLeague.set(candidate.competition, leagueCount);

    const issues: ResearchAgentIssue[] = [];
    if (fixtureCount > 1) {
      issues.push({
        code: 'SAME_FIXTURE_CORRELATION',
        severity: 'fail',
        detail: `More than one market on ${candidate.homeTeam} v ${candidate.awayTeam}; exposure is correlated.`,
      });
    }
    if (leagueCount > 3) {
      issues.push({
        code: 'LEAGUE_CONCENTRATION',
        severity: 'fail',
        detail: `${candidate.competition} already has 3 earlier picks on this slate.`,
      });
    }
    byKey.set(candidate.key, assess('portfolio', 'Portfolio / risk', issues));
  }

  if (candidates.length > 12) {
    findings.push(`High card count: ${candidates.length} candidates on one slate (cap guidance is 12).`);
  }
  for (const [fixtureId, count] of seenFixture) {
    if (count > 1) {
      const sample = candidates.find((c) => c.fixtureId === fixtureId);
      findings.push(
        `Same-match stack: ${count} markets on ${sample ? `${sample.homeTeam} v ${sample.awayTeam}` : fixtureId}.`
      );
    }
  }
  for (const [league, count] of seenLeague) {
    if (count > 2) findings.push(`League concentration: ${league} has ${count} candidates.`);
  }
  return { byKey, findings };
}

export function candidateVerdict(assessments: ResearchAgentAssessment[]): ResearchVerdict {
  if (assessments.some((item) => item.status === 'fail')) return 'veto';
  if (assessments.some((item) => item.status === 'warn')) return 'watch';
  return 'approve';
}

export function evaluateCandidateAgents(
  candidate: ResearchCandidate,
  context: AgentEvaluationContext
): { verdict: ResearchVerdict; assessments: ResearchAgentAssessment[]; vetoReasons: string[]; warnings: string[] } {
  const assessments = [
    assessDataQuality(candidate),
    assessPricing(candidate),
    assessCritic(candidate),
    assessCalibration(candidate, context),
  ];
  const verdict = candidateVerdict(assessments);
  const vetoReasons = assessments.flatMap((a) => a.issues.filter((i) => i.severity === 'fail').map((i) => i.detail));
  const warnings = assessments.flatMap((a) => a.issues.filter((i) => i.severity === 'warn').map((i) => i.detail));
  return { verdict, assessments, vetoReasons, warnings };
}

function baseCandidate(seed: {
  key: string;
  fixtureId: string;
  homeTeam: string;
  awayTeam: string;
  competition: string;
  matchDate: string;
  kickoffTime: string;
  kickoffTimestamp: number | null;
  score: string | null;
}): ResearchCandidate {
  return {
    ...seed,
    sources: [],
    selectionKey: '',
    selectionLabel: '',
    marketType: 'Goals',
    marketFamily: 'other',
    marketId: null,
    bookmaker: null,
    odds: 0,
    bestAvailableOdds: null,
    bestAvailableBookmaker: null,
    priceShoppingPct: null,
    closingOdds: null,
    closingPricedAt: null,
    clvPct: null,
    status: 'Pending',
    payoutPerUnit: null,
    resultDetail: '',
    ruleId: null,
    ruleVersion: null,
    histHit: null,
    histPicks: null,
    histAvgOdds: null,
    histRoi: null,
    breakEvenHitRate: null,
    edgePts: null,
    xgHome: null,
    xgAway: null,
    totalXg: null,
    minXg: null,
    xgGap: null,
    fwStatus: null,
    fwConfidence: null,
    fwEdge: null,
    fwEv: null,
    verdict: 'watch',
    agentAssessments: [],
    vetoReasons: [],
    warnings: [],
  };
}

function inferMarketType(selectionKey: string, selectionLabel: string): MarketType {
  const family = classifyMarketFamily({ selectionKey, selectionLabel });
  if (family === 'double-chance') return 'Double Chance';
  if (family === 'goals-ft' || family === 'goals-2h') return 'Goals';
  const key = selectionKey.toUpperCase();
  if (key.startsWith('BTTS')) return 'BTTS';
  if (key.startsWith('DNB')) return 'Draw No Bet';
  return '1X2';
}

function lockedLegToCandidate(leg: LockedRuleLeg, key: string): ResearchCandidate {
  const status: SettlementStatus = leg.settled
    ? leg.won === true
      ? 'Win'
      : leg.won === false
        ? 'Lost'
        : 'Void'
    : 'Pending';
  const marketType = inferMarketType(leg.selectionKey, leg.marketLabel);
  return {
    ...baseCandidate({
      key,
      fixtureId: leg.fixtureId,
      homeTeam: leg.homeTeam,
      awayTeam: leg.awayTeam,
      competition: leg.competition,
      matchDate: leg.dateIso,
      kickoffTime: leg.kickoffTime,
      kickoffTimestamp: null,
      score: leg.score,
    }),
    sources: ['Fixed rules'],
    selectionKey: leg.selectionKey,
    selectionLabel: leg.marketLabel,
    marketType,
    marketFamily: classifyMarketFamily({
      selectionKey: leg.selectionKey,
      selectionLabel: leg.marketLabel,
      marketType,
    }),
    bookmaker: leg.bookmaker || null,
    odds: leg.odds,
    status,
    payoutPerUnit: leg.settled ? (leg.won ? round(leg.odds, 2) : 0) : null,
    resultDetail: leg.score ? `FT ${leg.score}` : '',
    ruleId: `FIXED-${leg.selectionKey}`,
    ruleVersion: leg.ruleVersion,
    xgHome: leg.xgHome,
    xgAway: leg.xgAway,
    totalXg: leg.totalXg,
    minXg: leg.minXg,
    xgGap: leg.xgGap,
    fwStatus: leg.fwStatus,
    fwConfidence: leg.fwConfidence,
    fwEdge: leg.fwEdge,
    fwEv: leg.fwEv,
  };
}

function applyRulebookPick(candidate: ResearchCandidate, pick: RulebookPick, match: RulebookMatch, existing: boolean): ResearchCandidate {
  const next: ResearchCandidate = { ...candidate };
  if (!next.sources.includes('Daily stats screen')) next.sources = [...next.sources, 'Daily stats screen'];
  next.selectionKey = pick.selectionKey;
  next.selectionLabel = pick.selectionLabel;
  next.marketType = pick.marketType as MarketType;
  next.marketId = pick.marketId ?? next.marketId ?? null;
  next.marketFamily = classifyMarketFamily({
    selectionKey: next.selectionKey,
    selectionLabel: next.selectionLabel,
    marketType: next.marketType,
  });
  if (!existing) {
    next.odds = pick.odds;
    next.status = pick.status;
    next.payoutPerUnit = pick.payoutPerUnit;
    next.resultDetail = pick.resultDetail;
  } else {
    if (next.status === 'Pending' && pick.status !== 'Pending') {
      next.status = pick.status;
      next.payoutPerUnit = pick.payoutPerUnit;
    }
    if (!next.resultDetail) next.resultDetail = pick.resultDetail;
  }
  next.ruleId = pick.ruleId;
  next.ruleVersion = pick.ruleVersion;
  next.histHit = pick.historicalHitRate;
  next.histPicks = pick.historicalPicks;
  next.histAvgOdds = pick.historicalAvgOdds;
  next.histRoi = pick.historicalRoi;
  if (pick.context) {
    next.xgHome = pick.context.xgHome ?? next.xgHome;
    next.xgAway = pick.context.xgAway ?? next.xgAway;
    next.totalXg = pick.context.totalXg ?? next.totalXg;
    next.minXg = pick.context.minXg ?? next.minXg;
    next.xgGap = pick.context.xgGap ?? next.xgGap;
  }
  if (!next.score && match.score) next.score = match.score;
  if (!next.kickoffTimestamp) next.kickoffTimestamp = match.kickoffTimestamp ?? null;
  return next;
}

export function buildResearchCandidates(
  rulebook: RulebookScreenResponse,
  lockedDay: Pick<LockedRulesMonitorResponse, 'legs'>,
  context?: ResearchMarketContext
): ResearchCandidate[] {
  const byKey = new Map<string, ResearchCandidate>();

  for (const leg of lockedDay.legs) {
    const key = `${leg.fixtureId}:${leg.selectionKey}`;
    if (!byKey.has(key)) {
      byKey.set(key, lockedLegToCandidate(leg, key));
    }
  }

  for (const match of rulebook.matches) {
    for (const pick of match.picks) {
      const key = `${match.fixtureId}:${pick.selectionKey}`;
      const existing = byKey.get(key);
      if (existing) {
        byKey.set(key, applyRulebookPick(existing, pick, match, true));
      } else {
        const seed = baseCandidate({
          key,
          fixtureId: match.fixtureId,
          homeTeam: match.homeTeam,
          awayTeam: match.awayTeam,
          competition: match.competition,
          matchDate: match.matchDate,
          kickoffTime: match.kickoffTime,
          kickoffTimestamp: match.kickoffTimestamp ?? null,
          score: match.score,
        });
        byKey.set(key, applyRulebookPick(seed, pick, match, false));
      }
    }
  }

  const fixturesById = new Map((context?.fixtures ?? []).map((fixture) => [fixture.id, fixture]));

  // Price-aware baseline uses the price actually offered now, not the rule's
  // historical average odds. Both the break-even and edge are recalculated
  // after merging Fixed rules with the Daily stats screen.
  return [...byKey.values()]
    .map((candidate) => {
      const enriched = applyMarketContextToCandidate(
        candidate,
        fixturesById.get(candidate.fixtureId),
        context?.closingQuotes
      );
      const breakEvenHitRate =
        Number.isFinite(enriched.odds) && enriched.odds > 1
          ? round(100 / enriched.odds, 1)
          : null;
      const edgePts =
        enriched.histHit !== null && breakEvenHitRate !== null
          ? round(enriched.histHit - breakEvenHitRate, 1)
          : null;
      return { ...enriched, breakEvenHitRate, edgePts };
    })
    .sort(
      (a, b) =>
        a.matchDate.localeCompare(b.matchDate) ||
        a.kickoffTime.localeCompare(b.kickoffTime) ||
        a.homeTeam.localeCompare(b.homeTeam) ||
        a.selectionKey.localeCompare(b.selectionKey)
    );
}

export function applyAgentsToCandidates(
  candidates: ResearchCandidate[],
  context: AgentEvaluationContext
): { candidates: ResearchCandidate[]; findings: string[] } {
  const evaluated = candidates.map((candidate) => {
    const result = evaluateCandidateAgents(candidate, context);
    return {
      ...candidate,
      verdict: result.verdict,
      agentAssessments: result.assessments,
      vetoReasons: result.vetoReasons,
      warnings: result.warnings,
    } satisfies ResearchCandidate;
  });
  const portfolio = assessPortfolio(evaluated);
  const withPortfolio = evaluated.map((candidate) => {
    const assessment = portfolio.byKey.get(candidate.key);
    if (!assessment) return candidate;
    const assessments = [...candidate.agentAssessments, assessment];
    const verdict = candidateVerdict(assessments);
    return {
      ...candidate,
      agentAssessments: assessments,
      verdict,
      vetoReasons: assessments.flatMap((a) => a.issues.filter((i) => i.severity === 'fail').map((i) => i.detail)),
      warnings: assessments.flatMap((a) => a.issues.filter((i) => i.severity === 'warn').map((i) => i.detail)),
    } satisfies ResearchCandidate;
  });
  return { candidates: withPortfolio, findings: portfolio.findings };
}

export function summarizeCommittee(
  candidates: ResearchCandidate[],
  portfolioFindings: string[]
): CommitteeSummary {
  const counts: Record<ResearchVerdict, number> = { approve: 0, watch: 0, veto: 0 };
  const agentStatus: Record<ResearchAgentName, Record<ResearchAgentStatus, number>> = {
    data: { pass: 0, warn: 0, fail: 0 },
    pricing: { pass: 0, warn: 0, fail: 0 },
    critic: { pass: 0, warn: 0, fail: 0 },
    calibration: { pass: 0, warn: 0, fail: 0 },
    portfolio: { pass: 0, warn: 0, fail: 0 },
  };
  const reasons = new Map<string, { count: number; sample: string }>();

  for (const candidate of candidates) {
    counts[candidate.verdict] += 1;
    for (const assessment of candidate.agentAssessments) {
      agentStatus[assessment.agent][assessment.status] += 1;
      for (const issue of assessment.issues) {
        if (issue.severity !== 'fail') continue;
        const existing = reasons.get(issue.code);
        if (existing) existing.count += 1;
        else reasons.set(issue.code, { count: 1, sample: issue.detail });
      }
    }
  }

  const reasonCounts = [...reasons.entries()]
    .map(([code, value]) => ({ code, count: value.count, sample: value.sample }))
    .sort((a, b) => b.count - a.count || a.code.localeCompare(b.code));

  return {
    counts,
    agentStatus,
    reasonCounts,
    portfolioFindings,
    summary: `${candidates.length} candidates: ${counts.approve} approve, ${counts.watch} watch, ${counts.veto} veto.`,
  };
}

export function buildPreregistration(): ResearchPreregistration {
  const familyMinSettled = Object.fromEntries(
    RESEARCH_MARKET_FAMILIES.map((family) => [family, FAMILY_PROMOTION_CRITERIA[family].minSettled])
  ) as Record<ResearchMarketFamily, number>;
  const familyMinClv = Object.fromEntries(
    RESEARCH_MARKET_FAMILIES.map((family) => [family, FAMILY_PROMOTION_CRITERIA[family].minClvSamples])
  ) as Record<ResearchMarketFamily, number>;
  return {
    id: PREREGISTRATION_ID,
    lockedAt: PREREGISTRATION_LOCKED_AT,
    status: 'pre-registered',
    primaryMetric: { ...PRIMARY_PROMOTION_METRIC },
    sampleRule: {
      minSnapshotDates: PROMOTION_CRITERIA.minSnapshotDates,
      minSettledApprovedPerFamily: Math.min(...RESEARCH_MARKET_FAMILIES.map((family) => FAMILY_PROMOTION_CRITERIA[family].minSettled)),
      minClvSamplesPerFamily: Math.min(...RESEARCH_MARKET_FAMILIES.map((family) => FAMILY_PROMOTION_CRITERIA[family].minClvSamples)),
      familyMinSettled,
      note: `Thresholds are locked before forward snapshots. A family is evaluated only on settled approved shadow picks from its own market family; pending and void picks do not count toward the sample minimum. Capture needs at least ${PROMOTION_CRITERIA.minSnapshotDates} distinct saved matchdays. CLV sample minimums per family: ${RESEARCH_MARKET_FAMILIES.map((family) => `${MARKET_FAMILY_LABELS[family]} ${familyMinClv[family]}`).join(', ')}. No early stopping or threshold edits after the first snapshot.`,
    },
    secondaryGuardrails: [
      'Approved surface ROI must clear the family ROI threshold and beat the unfiltered baseline in the same family.',
      'Approved hit rate minus the current-price break-even must clear the family edge-gap threshold.',
      'Average closing-line value must be non-negative over the family CLV sample minimum.',
      'Primary metric: lower bound of the 95% day-cluster bootstrap ROI interval must clear the family floor.',
    ],
    changePolicy:
      'Any change to the primary metric, family thresholds or sample rule requires a new pre-registration id and restarts the forward shadow clock for affected families. Earlier results remain in the append-only audit log.',
  };
}

function familyBuckets(shadow: ShadowSummary, family: ResearchMarketFamily): ShadowBucketStats {
  const existing = shadow.families?.[family];
  if (existing) return existing;
  return emptyShadowBucketStats(`shadow:${family}`, `Shadow ${MARKET_FAMILY_LABELS[family]}`);
}

function familyReadiness(
  shadow: ShadowSummary,
  family: ResearchMarketFamily
): FamilyPromotionReadiness {
  const criteria = FAMILY_PROMOTION_CRITERIA[family];
  const buckets = familyBuckets(shadow, family);
  const { approve, all } = buckets;
  const sampleReady = approve.settled >= criteria.minSettled;
  const ci = approve.roiCi95 ?? null;
  const checks: PromotionCheck[] = [
    {
      id: 'approved-sample',
      label: `Approved settled sample >= ${criteria.minSettled}`,
      status: sampleReady ? 'pass' : 'pending',
      detail: `${approve.settled}/${criteria.minSettled} settled approved ${criteria.label.toLowerCase()} picks (${approve.pending} pending).`,
    },
    {
      id: 'primary-metric',
      label: `Primary metric: approved ROI 95% CI lower bound >= ${criteria.minRoiCiLowPct.toFixed(1)}%`,
      status: !sampleReady || !ci ? 'pending' : ci.lowPct >= criteria.minRoiCiLowPct ? 'pass' : 'fail',
      detail: ci
        ? `95% CI [${ci.lowPct.toFixed(1)}%, ${ci.highPct.toFixed(1)}%] across ${ci.clusters} settled day clusters (${ci.iterations} resamples, seed ${ci.seed}).`
        : 'Needs at least two settled shadow days for the day-cluster bootstrap.',
    },
    {
      id: 'approved-roi',
      label: `Approved ROI >= +${criteria.minRoiPct}%`,
      status: !sampleReady ? 'pending' : (approve.roi ?? -Infinity) >= criteria.minRoiPct ? 'pass' : 'fail',
      detail:
        approve.roi === null
          ? 'No settled approved picks yet.'
          : `Approved ROI ${approve.roi.toFixed(1)}% at avg odds ${approve.avgOdds?.toFixed(2) ?? '—'}.`,
    },
    {
      id: 'approved-edge',
      label: `Approved hit rate clears break-even by >= ${criteria.minEdgeGapPts}pp`,
      status: !sampleReady ? 'pending' : (approve.edgeGapPts ?? -Infinity) >= criteria.minEdgeGapPts ? 'pass' : 'fail',
      detail:
        approve.edgeGapPts === null
          ? 'No settled approved picks yet.'
          : `Hit ${pct(approve.hitRate)} vs break-even ${pct(approve.breakEvenHitRate)} (${approve.edgeGapPts > 0 ? '+' : ''}${approve.edgeGapPts.toFixed(1)}pp).`,
    },
    {
      id: 'approved-clv',
      label: `Average CLV >= ${criteria.minAvgClvPct.toFixed(1)}% over >= ${criteria.minClvSamples} samples`,
      status:
        approve.clvSamples < criteria.minClvSamples
          ? 'pending'
          : (approve.avgClvPct ?? -Infinity) >= criteria.minAvgClvPct
            ? 'pass'
            : 'fail',
      detail: `${approve.clvSamples}/${criteria.minClvSamples} CLV samples; average ${pct(approve.avgClvPct)}.`,
    },
    {
      id: 'beats-baseline',
      label: 'Approved ROI beats the unfiltered family baseline',
      status:
        !sampleReady || all.settled < criteria.minSettled
          ? 'pending'
          : (approve.roi ?? -Infinity) > (all.roi ?? -Infinity)
            ? 'pass'
            : 'fail',
      detail:
        approve.roi !== null && all.roi !== null
          ? `Approved ${approve.roi.toFixed(1)}% vs all ${criteria.label.toLowerCase()} candidates ${all.roi.toFixed(1)}%.`
          : 'Waiting for both approved and family baseline samples to settle.',
    },
  ];
  const ready = checks.every((check) => check.status === 'pass');
  const failed = checks.filter((check) => check.status === 'fail').length;
  const summary = ready
    ? `${criteria.label}: all pre-registered family gates pass (${approve.settled} settled, ROI ${approve.roi?.toFixed(1) ?? '—'}%).`
    : failed > 0
      ? `${criteria.label}: ${failed} gate(s) failing (${approve.settled}/${criteria.minSettled} settled approved).`
      : `${criteria.label}: accumulating sample (${approve.settled}/${criteria.minSettled} settled approved).`;
  return {
    family,
    label: criteria.label,
    ready,
    summary,
    approve,
    all,
    criteria,
    checks,
  };
}

function promotionCheckStatus(items: FamilyPromotionReadiness): 'pass' | 'pending' | 'fail' {
  if (items.checks.some((check) => check.status === 'fail')) return 'fail';
  return items.ready ? 'pass' : 'pending';
}

export function buildPromotionReadiness(shadow: ShadowSummary): PromotionReadiness {
  const families = RESEARCH_MARKET_FAMILIES.map((family) => familyReadiness(shadow, family));
  const active = families.filter(
    (item) => (familyBuckets(shadow, item.family).all.picks ?? 0) > 0
  );
  const measurable: PromotionCheck[] = [
    {
      id: 'capture-days',
      label: `Shadow capture run (${PROMOTION_CRITERIA.minSnapshotDates} distinct days)`,
      status: shadow.dates.length >= PROMOTION_CRITERIA.minSnapshotDates ? 'pass' : 'pending',
      detail: `${shadow.dates.length}/${PROMOTION_CRITERIA.minSnapshotDates} days saved; latest ${shadow.latestRecordedAt ?? '—'}.`,
    },
    {
      id: 'family-evidence',
      label: 'At least one market family has shadow candidates',
      status: active.length > 0 ? 'pass' : 'pending',
      detail:
        active.length > 0
          ? `Tracked families: ${active.map((item) => item.label).join(', ')}.`
          : 'Save a snapshot with candidates to start family evaluation.',
    },
    ...active.map((item) => ({
      id: `family:${item.family}`,
      label: `${item.label} passes its pre-registered family thresholds`,
      status: promotionCheckStatus(item),
      detail: item.summary,
    })),
    {
      id: 'manual-review',
      label: 'Manual owner review and explicit promotion',
      status: 'pending',
      detail: 'Admin-only page. Nothing auto-promotes into Matchday Slate or tickets.',
    },
  ];

  const measured = measurable.filter((check) => check.id !== 'manual-review');
  const ready = measured.every((check) => check.status === 'pass');
  return {
    ready,
    summary: ready
      ? 'All measurable per-family shadow criteria pass. Manual review is still required before promotion.'
      : 'Not ready: shadow evidence is still accumulating or at least one active family is below its pre-registered promotion bar. Keep this page admin-only.',
    criteria: {
      minSnapshotDates: PROMOTION_CRITERIA.minSnapshotDates,
      primaryMetric: PRIMARY_PROMOTION_METRIC.id,
      families: FAMILY_PROMOTION_CRITERIA,
    },
    checks: measurable,
    families,
  };
}

export interface BuildRulebookResearchArgs {
  dateIso: string;
  rulebook: RulebookScreenResponse;
  lockedDay: LockedRulesMonitorResponse;
  fixedRulesLifetime: LockedRulesMonitorResponse;
  shadow: ShadowSummary;
  fixtures?: Fixture[];
  closingQuotes?: Map<string, ResearchClosingQuote>;
}

export function buildRulebookResearchReport(args: BuildRulebookResearchArgs): RulebookResearchReport {
  const { rulebook, lockedDay, fixedRulesLifetime, shadow } = args;
  const fixedRulesLifetimeTruth = surfaceFromMonitorDay(
    fixedRulesLifetime.totals,
    'fixed-rules',
    'Fixed rules (lifetime)'
  );
  const dailyStatsLifetimeTruth = surfaceFromMonitorDay(
    rulebook.monitor.totals,
    'daily-stats',
    'Daily stats screen (lifetime)'
  );

  const baseCandidates = buildResearchCandidates(rulebook, lockedDay, {
    fixtures: args.fixtures,
    closingQuotes: args.closingQuotes,
  });
  const context: AgentEvaluationContext = {
    fixedRulesSettled: fixedRulesLifetime.totals.settled,
    fixedRulesRoi: fixedRulesLifetime.totals.roi,
  };
  const { candidates, findings } = applyAgentsToCandidates(baseCandidates, context);
  const committee = summarizeCommittee(candidates, findings);
  const sortedCandidates = [...candidates].sort(
    (a, b) =>
      verdictRank(a.verdict) - verdictRank(b.verdict) ||
      a.kickoffTime.localeCompare(b.kickoffTime) ||
      a.homeTeam.localeCompare(b.homeTeam)
  );

  const fixedToday = summarizeCandidates(
    candidates.filter((c) => c.sources.includes('Fixed rules')),
    'today-fixed-rules',
    'Fixed rules (today)'
  );
  const dailyToday = summarizeCandidates(
    candidates.filter((c) => c.sources.includes('Daily stats screen')),
    'today-daily-stats',
    'Daily stats screen (today)'
  );
  const mergedToday = summarizeCandidates(candidates, 'today-merged', 'Merged (today)');

  const dailyMonitor: { days: RulebookMonitorDay[]; totals: RulebookMonitorDay } = {
    days: rulebook.monitor.days,
    totals: rulebook.monitor.totals,
  };
  const fixedMonitor: { days: LockedRulesDaySummary[]; totals: LockedRulesDaySummary } = {
    days: fixedRulesLifetime.days,
    totals: fixedRulesLifetime.totals,
  };

  return {
    dateIso: args.dateIso,
    generatedAt: new Date().toISOString(),
    mode: 'shadow-admin-only',
    rulebookVersion: RULEBOOK_VERSION,
    lockedRulesVersion: LOCKED_RULES_VERSION,
    study: rulebook.study,
    excludedDateIso: rulebook.excludedDateIso,
    surfaces: {
      fixedRulesLifetime: fixedRulesLifetimeTruth,
      dailyStatsLifetime: dailyStatsLifetimeTruth,
      today: {
        fixedRules: fixedToday,
        dailyStats: dailyToday,
        merged: mergedToday,
      },
    },
    candidates: sortedCandidates,
    committee,
    monitor: { dailyStats: dailyMonitor, fixedRules: fixedMonitor },
    shadow,
    promotion: buildPromotionReadiness(shadow),
    preregistration: buildPreregistration(),
    caveats: [
      `Shadow research build ${RESEARCH_VERSION}. Admin-only: these verdicts are not shown to daily users and do not alter Matchday Slate, Pro tabs or ticket building.`,
      ...rulebook.caveats,
      'Agent committee verdicts are deterministic shadow gates over archived/live inputs; they are not LLM text and are not betting instructions.',
      'Forward shadow ledger only: snapshots are stored per admin action. Re-open and refresh a date after settlement to update outcomes.',
      'Promotion requires manual review after every measurable criterion passes on a forward, settled sample.',
    ],
  };
}
