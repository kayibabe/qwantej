import type { FrameworkStatus, ReasonCode } from '../framework/config.ts';

/**
 * User-facing wording for framework decisions. The engine's status and reason
 * codes are stable API identifiers, not explanations: anything shown to a user
 * goes through here so raw keys never leak into tooltips or tables.
 *
 * The labels are verdicts, not engine states: a reader should be able to act
 * on "Not recommended" without knowing what a framework gate is.
 */
export const FRAMEWORK_STATUS_LABEL: Record<FrameworkStatus, string> = {
  QUALIFIED: 'Recommended by our checks',
  CONDITIONAL_REVIEW: 'Needs a second look',
  SCREEN_ONLY: 'Shown for information only',
  REJECTED: 'Not recommended',
  INSUFFICIENT_DATA: 'Not enough data to rate',
};

/** Compact visible label for dense chips and table cells. */
export const FRAMEWORK_STATUS_SHORT: Record<FrameworkStatus, string> = {
  QUALIFIED: 'Recommended',
  CONDITIONAL_REVIEW: 'Needs a look',
  SCREEN_ONLY: 'Info only',
  REJECTED: 'Not recommended',
  INSUFFICIENT_DATA: 'No rating',
};

export function frameworkStatusLabel(status: string | null | undefined): string {
  return (status && FRAMEWORK_STATUS_SHORT[status as FrameworkStatus]) || 'No rating';
}

export const REASON_CODE_LABEL: Record<ReasonCode, string> = {
  ODDS_BELOW_MIN: 'The price is below the minimum',
  EDGE_BELOW_MIN: 'Our edge over the market is below the required margin',
  NON_POSITIVE_EV: 'Expected return is not positive',
  STRESS_EV_NON_POSITIVE:
    'Expected return is not positive even with a cautious estimate',
  MARKET_UNSUITABLE: 'This market does not suit this match',
  INSUFFICIENT_CONFIDENCE: 'Not enough evidence for this market',
  MARKET_ROI_NEGATIVE: 'This market has lost money in settled results',
  EDGE_OUTLIER: 'Our edge looks too large to trust',
  SIGNAL_CONFLICT: 'Our signals disagree',
  SUITABILITY_REVIEW: 'This match needs a closer look',
  STALE_ODDS: 'The odds are out of date',
  INCOMPLETE_MARKET: 'The bookmaker is missing one side',
  PROVIDER_UNAUDITED: 'The data provider has not been checked',
  UNRESOLVED_RISK_FLAG: 'A risk check is still open',
  NO_MODEL_PROBABILITY: 'No rating available for this market',
  DATA_QUALITY_FAILURE: 'The data failed a quality check',
  NO_LEAGUE_BASELINE: 'Not enough history in this competition',
  NO_TEAM_HISTORY: 'A team has no earlier matches',
  LOW_MODEL_CONFIDENCE: 'Not enough matches to rate this fixture',
  INDEX_SUM_INVALID: 'The provider’s odds do not add up',
  SLATE_CAP_EXCEEDED: 'Daily staking limit reached',
  FORM_NOT_SUPPORTIVE: 'Recent form does not support this side',
  SAME_FIXTURE_SECONDARY: 'Second market from the same match',
  INVALID_LEG_COUNT: 'Wrong number of legs',
  UNQUALIFIED_LEG: 'One leg is not recommended',
  SAME_FIXTURE_NOT_ACCA: 'Two legs are from the same match',
  ACCA_NON_POSITIVE_EV: "The ticket's expected return is not positive",
  SHARED_TEAM_DEPENDENCE: 'Legs share a team',
  SHARED_COMPETITION_DEPENDENCE: 'Legs share a competition',
};

/** One short, human-readable line; unknown codes are dropped, never printed. */
export function frameworkDecisionCopy(
  status: string | null | undefined,
  reasonCodes: readonly string[] = []
): string {
  if (!status) return 'No rating attached';
  const label = FRAMEWORK_STATUS_LABEL[status as FrameworkStatus] ?? 'Rating';
  const reasons = reasonCodes
    .map((code) => REASON_CODE_LABEL[code as ReasonCode])
    .filter((text): text is string => Boolean(text));
  return reasons.length > 0 ? `${label} · ${reasons.slice(0, 2).join(' · ')}` : label;
}
