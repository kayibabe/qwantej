import type { MarketType, SettlementStatus } from './fixtures.ts';
import type { RulebookMonitorDay } from './analytics.ts';

/**
 * Admin-only shadow research copy of the rule-based Picks screen.
 *
 * Nothing in this contract feeds the daily Matchday Slate, Pro pick surfaces or
 * saved-ticket builder. It exists so price-aware gates, agent vetoes and the
 * forward-only shadow ledger can be watched before any promotion decision.
 */

export type ResearchAgentName = 'data' | 'pricing' | 'critic' | 'calibration' | 'portfolio';

export type ResearchAgentStatus = 'pass' | 'warn' | 'fail';

export type ResearchVerdict = 'approve' | 'watch' | 'veto';

export type ResearchMarketFamily =
  | 'goals-ft'
  | 'goals-2h'
  | 'double-chance'
  | 'other';

export interface ResearchAgentIssue {
  code: string;
  severity: 'warn' | 'fail';
  detail: string;
}

export interface ResearchAgentAssessment {
  agent: ResearchAgentName;
  label: string;
  status: ResearchAgentStatus;
  issues: ResearchAgentIssue[];
}

export interface ResearchCandidate {
  key: string;
  fixtureId: string;
  homeTeam: string;
  awayTeam: string;
  competition: string;
  matchDate: string;
  kickoffTime: string;
  kickoffTimestamp: number | null;
  score: string | null;
  sources: Array<'Fixed rules' | 'Daily stats screen'>;
  selectionKey: string;
  selectionLabel: string;
  marketType: MarketType;
  marketFamily: ResearchMarketFamily;
  marketId: string | null;
  bookmaker: string | null;
  odds: number;
  /** Best price across every quote available for this selection at capture time. */
  bestAvailableOdds: number | null;
  bestAvailableBookmaker: string | null;
  /** How much the captured price lags the best available quote, in percent. */
  priceShoppingPct: number | null;
  /** Latest pre-kickoff quote observed for this selection, when available. */
  closingOdds: number | null;
  closingPricedAt: string | null;
  /** Closing-line value: (captured / closing - 1) * 100. */
  clvPct: number | null;
  status: SettlementStatus;
  payoutPerUnit: number | null;
  resultDetail: string;
  ruleId: string | null;
  ruleVersion: string | null;
  histHit: number | null;
  histPicks: number | null;
  histAvgOdds: number | null;
  histRoi: number | null;
  breakEvenHitRate: number | null;
  edgePts: number | null;
  xgHome: number | null;
  xgAway: number | null;
  totalXg: number | null;
  minXg: number | null;
  xgGap: number | null;
  fwStatus: string | null;
  fwConfidence: string | null;
  fwEdge: number | null;
  fwEv: number | null;
  verdict: ResearchVerdict;
  agentAssessments: ResearchAgentAssessment[];
  vetoReasons: string[];
  warnings: string[];
}

export interface RoiConfidenceInterval {
  lowPct: number;
  highPct: number;
  /** Confidence level as a fraction, e.g. 0.95. */
  confidence: number;
  /** Number of bootstrap iterations that produced a non-empty sample. */
  iterations: number;
  /** Number of settled shadow dates resampled as clusters. */
  clusters: number;
  seed: number;
}

export interface SurfaceTruth {
  key: string;
  label: string;
  picks: number;
  settled: number;
  wins: number;
  losses: number;
  voids: number;
  pending: number;
  hitRate: number | null;
  avgOdds: number | null;
  breakEvenHitRate: number | null;
  /** Hit rate minus the break-even hit rate the average price demands. */
  edgeGapPts: number | null;
  roi: number | null;
  pnl: number;
  clvSamples: number;
  avgClvPct: number | null;
  /** Cluster-bootstrap 95% ROI interval. Shadow buckets only. */
  roiCi95?: RoiConfidenceInterval | null;
  verdict: 'no-sample' | 'positive' | 'negative';
}

export interface CommitteeSummary {
  counts: Record<ResearchVerdict, number>;
  agentStatus: Record<ResearchAgentName, Record<ResearchAgentStatus, number>>;
  reasonCounts: Array<{ code: string; count: number; sample: string }>;
  portfolioFindings: string[];
  summary: string;
}

export interface ShadowBucketStats {
  approve: SurfaceTruth;
  watch: SurfaceTruth;
  veto: SurfaceTruth;
  all: SurfaceTruth;
}

export interface PriceShoppingSummary {
  samples: number;
  avgGapPct: number | null;
  /** Share of quotes that were already at the best available price, in percent. */
  atBestPct: number | null;
}

export interface ResearchAuditEventSummary {
  eventId: string;
  type: 'snapshot' | 'promotion_review';
  recordedAt: string;
  dateIso: string | null;
  contentHash: string;
  candidateCount: number | null;
  decision: ResearchPromotionDecision | null;
  note: string | null;
  promotionReady: boolean | null;
}

export interface ResearchAuditSummary {
  eventCount: number;
  snapshotEvents: number;
  decisionEvents: number;
  /** False when a stored audit line is malformed or breaks the hash chain. */
  chainValid: boolean;
  latest: ResearchAuditEventSummary[];
}

export interface ShadowSummary {
  dates: string[];
  snapshotCount: number;
  latestRecordedAt: string | null;
  buckets: ShadowBucketStats;
  families: Record<ResearchMarketFamily, ShadowBucketStats>;
  priceShopping: PriceShoppingSummary;
  audit: ResearchAuditSummary;
}

export interface PromotionCheck {
  id: string;
  label: string;
  status: 'pass' | 'pending' | 'fail';
  detail: string;
}

export interface FamilyPromotionCriteria {
  label: string;
  minSettled: number;
  minRoiPct: number;
  minEdgeGapPts: number;
  /** The lower bound of the 95% ROI confidence interval must clear this. */
  minRoiCiLowPct: number;
  minClvSamples: number;
  minAvgClvPct: number;
}

export type FamilyPromotionCriteriaMap = Record<ResearchMarketFamily, FamilyPromotionCriteria>;

export interface FamilyPromotionReadiness {
  family: ResearchMarketFamily;
  label: string;
  ready: boolean;
  summary: string;
  approve: SurfaceTruth;
  all: SurfaceTruth;
  criteria: FamilyPromotionCriteria;
  checks: PromotionCheck[];
}

export interface ResearchPreregistration {
  id: string;
  lockedAt: string;
  status: 'pre-registered';
  primaryMetric: {
    id: string;
    label: string;
    definition: string;
    rule: string;
  };
  sampleRule: {
    minSnapshotDates: number;
    minSettledApprovedPerFamily: number;
    minClvSamplesPerFamily: number;
    familyMinSettled: Record<ResearchMarketFamily, number>;
    note: string;
  };
  secondaryGuardrails: string[];
  changePolicy: string;
}

export interface PromotionReadiness {
  /** True only when every measurable shadow criterion passes. Manual review is still required. */
  ready: boolean;
  summary: string;
  criteria: {
    minSnapshotDates: number;
    primaryMetric: string;
    families: FamilyPromotionCriteriaMap;
  };
  checks: PromotionCheck[];
  families: FamilyPromotionReadiness[];
}

export interface RulebookResearchReport {
  dateIso: string;
  generatedAt: string;
  mode: 'shadow-admin-only';
  rulebookVersion: string;
  lockedRulesVersion: string;
  study: {
    firstDateIso: string | null;
    lastDateIso: string | null;
    sampleDates: number;
    samplePicks: number;
  };
  excludedDateIso: string | null;
  surfaces: {
    fixedRulesLifetime: SurfaceTruth;
    dailyStatsLifetime: SurfaceTruth;
    today: {
      fixedRules: SurfaceTruth;
      dailyStats: SurfaceTruth;
      merged: SurfaceTruth;
    };
  };
  candidates: ResearchCandidate[];
  committee: CommitteeSummary;
  monitor: {
    dailyStats: {
      days: RulebookMonitorDay[];
      totals: RulebookMonitorDay;
    };
    fixedRules: {
      days: Array<{
        dateIso: string;
        picks: number;
        settled: number;
        wins: number;
        losses: number;
        hitRate: number | null;
        avgOdds: number | null;
        roi: number | null;
        pnl: number;
        pending: number;
        ruleVersion: string;
      }>;
      totals: {
        dateIso: string;
        picks: number;
        settled: number;
        wins: number;
        losses: number;
        hitRate: number | null;
        avgOdds: number | null;
        roi: number | null;
        pnl: number;
        pending: number;
        ruleVersion: string;
      };
    };
  };
  shadow: ShadowSummary;
  promotion: PromotionReadiness;
  preregistration: ResearchPreregistration;
  caveats: string[];
}

export type ResearchPromotionDecision = 'hold' | 'approve' | 'reject';

export interface ResearchAuditEvent {
  schemaVersion: '1.0';
  eventId: string;
  type: 'snapshot' | 'promotion_review';
  recordedAt: string;
  dateIso: string | null;
  /** SHA-256 of this event payload plus the previous event's contentHash. */
  contentHash: string;
  /** Hash link to the previous audit event; null for the first event. */
  prevHash: string | null;
  candidates: ResearchCandidate[] | null;
  promotion: PromotionReadiness | null;
  decision: ResearchPromotionDecision | null;
  note: string | null;
}

export interface ResearchReviewResponse {
  event: ResearchAuditEventSummary;
  shadow: ShadowSummary;
  promotion: PromotionReadiness;
}

export interface RulebookResearchSnapshotFile {
  schemaVersion: '1.0' | '1.1';
  dateIso: string;
  recordedAt: string;
  contentHash?: string;
  preregistrationId?: string;
  candidates: ResearchCandidate[];
}
