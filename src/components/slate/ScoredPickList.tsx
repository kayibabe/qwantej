import type { ReactNode } from 'react';
import type { Fixture } from '../../types/fixtures.ts';
import type { FamilyRecord, ScoredPickRow } from '../../utils/slateDesk.ts';
import { DEFAULT_FRAMEWORK_CONFIG, type SuitabilityFlag } from '../../framework/config.ts';
import { ticketPolicyFor } from '../../utils/marketPolicy.ts';
import { frameworkDecisionCopy } from '../../utils/frameworkCopy.ts';
import { fmtClockTime, fmtFixed, fmtOdds, fmtPercent } from '../../utils/format.ts';
import { ODDS_FORMAT_HEADER, formatOddsValue } from '../../utils/oddsFormat.ts';
import { InfoHint } from '../ui/DataCard.tsx';
import { useOddsFormat } from '../ui/OddsFormat.tsx';
import {
  RecordField,
  RecordList,
  RecordRow,
} from '../ui/RecordList.tsx';
import { SettlementLabel } from '../SettlementLabel.tsx';
import { ConfidenceBadge, FixtureMeta, RoiValue } from './deskShared.tsx';

interface ScoredPickListProps {
  rows: ScoredPickRow[];
  kickoffZone: string;
  ariaLabel: string;
  empty?: ReactNode;
  /** Optional leading control, such as the add-to-ticket checkbox. */
  renderLeading?: (row: ScoredPickRow) => ReactNode;
  onOpenFixture?: (fixture: Fixture) => void;
  showConfidence?: boolean;
  familyByType?: Map<string, FamilyRecord>;
  /**
   * When false the fixture header is omitted because the caller already grouped
   * rows by match (the Picks page's grouped view).
   */
  showFixtureHeader?: boolean;
  /** Drops the list card styling when nested inside a caller-provided card. */
  plainList?: boolean;
  /**
   * Optional caller-supplied block reason for a row. When supplied it replaces
   * the policy-only message so a started match is explained too.
   */
  blockedReason?: (row: ScoredPickRow) => string | null;
}

const FLAG_LABELS: Record<SuitabilityFlag, string> = {
  ONE_SIDED_ATTACK: 'One-sided attack',
  DEFENSIVE_WALL_WARNING: 'Defensive wall',
  BALANCED_ATTACK_WEAK_DEFENCE: 'Balanced attack, weak defence',
  FAVOURITE_WEAK_ATTACK: 'Favourite weak attack',
  SIGNAL_CONFLICT: 'Signal conflict',
  DRAW_RISK: 'Draw risk',
  LOW_SCORING_WARNING: 'Low scoring',
  FAILED_TO_SCORE_RISK: 'Failed to score risk',
  INDEX_SUM_INVALID: 'Odds index invalid',
};

function edgeTone(edgePts: number | null): string {
  if (edgePts === null) return 'text-slate-500';
  if (edgePts > 0) return 'text-emerald-700';
  if (edgePts < 0) return 'text-red-600';
  return 'text-slate-600';
}

/** Compact age for a captured price, e.g. "12m ago" or "snapshot". */
function oddsAgeLabel(pricedAt: string | null | undefined): string {
  if (!pricedAt) return 'snapshot';
  const captured = Date.parse(pricedAt);
  if (!Number.isFinite(captured)) return 'snapshot';
  const minutes = Math.max(0, Math.floor((Date.now() - captured) / 60000));
  if (minutes < 1) return 'just captured';
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

/**
 * Responsive scored pick rows shared by the Picks page and strategy tickets.
 *
 * The primary row is the decision: selection and qualification, visible price
 * at its bookmaker with age, model vs fair, edge and stake, plus any risk flag.
 * Research-only metrics (confidence, calibration and family ROI) stay behind
 * the per-row Research detail disclosure so the decision is not crowded out by
 * model diagnostics.
 */
export function ScoredPickList({
  rows,
  kickoffZone,
  ariaLabel,
  empty,
  renderLeading,
  onOpenFixture,
  showConfidence = false,
  familyByType,
  showFixtureHeader = true,
  plainList = false,
  blockedReason,
}: ScoredPickListProps) {
  const format = useOddsFormat();

  if (rows.length === 0 && empty) return <>{empty}</>;

  return (
    <RecordList ariaLabel={ariaLabel} plain={plainList}>
      {rows.map((row) => {
        const leading = renderLeading?.(row);
        const fixtureLabel = `${row.fixture.homeTeam} v ${row.fixture.awayTeam}`;
        // The add-to-ticket checkbox can be disabled by market policy, and the
        // reason used to live only in its hover title. Surface it in the row so
        // a reader sees why a market is analytics-only without hovering.
        const ticketPolicy = ticketPolicyFor(row.market, row.fixture);
        const rowBlockedReason =
          blockedReason?.(row) ??
          (ticketPolicy.allowInTicket ? null : ticketPolicy.reason);
        const frameworkReasons = row.market.framework?.reasonCodes ?? [];
        const riskFlags = row.market.framework?.flags ?? [];
        const capturedTime = row.pricedAt
          ? `${fmtClockTime(row.pricedAt)} ${kickoffZone}`
          : 'snapshot';
        const priceBook = row.bookmaker ? `@${row.bookmaker}` : '@snapshot';
        const priceAge = oddsAgeLabel(row.pricedAt);
        const oddsTitle = `${
          row.bookmaker ? `${row.bookmaker} · ` : ''
        }Captured ${capturedTime} · ${priceAge} · snapshot price, not live`;
        const decisionCopy = frameworkDecisionCopy(
          row.frameworkStatus,
          frameworkReasons
        );
        const hasResearchDetail =
          showConfidence ||
          Boolean(familyByType) ||
          row.calibratedProbability != null ||
          row.usedProbability != null ||
          row.edgeUsedPts != null;

        return (
          <RecordRow key={row.key} data-pick-row>
            <div className="flex items-start gap-2.5">
              {leading && <div className="shrink-0 pt-0.5">{leading}</div>}
              <div className="min-w-0 flex-1">
                {showFixtureHeader && (
                  <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-2">
                    <div className="min-w-0">
                      <FixtureMeta
                        kickoffTime={row.kickoffTime}
                        competition={row.fixture.competition}
                        score={row.score}
                        state={row.state}
                        zone={kickoffZone}
                      />
                      {onOpenFixture ? (
                        <button
                          type="button"
                          onClick={() => onOpenFixture(row.fixture)}
                          title="Open match detail"
                          className="mt-0.5 block break-words text-left text-sm font-semibold text-slate-900 underline-offset-2 hover:text-emerald-800 hover:underline cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-700"
                        >
                          {fixtureLabel}
                        </button>
                      ) : (
                        <p className="mt-0.5 break-words text-sm font-semibold text-slate-900">
                          {fixtureLabel}
                        </p>
                      )}
                    </div>

                    <div className="flex shrink-0 flex-wrap items-center gap-2">
                      <SettlementLabel status={row.result} past />
                    </div>
                  </div>
                )}

                <div className={showFixtureHeader ? 'mt-2 min-w-0' : 'min-w-0'}>
                  <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5">
                    <p
                      className="break-words text-sm font-medium text-slate-800"
                      title={row.market.rationale || undefined}
                    >
                      {row.selectionLabel}
                      <span className="ml-1.5 text-xs font-normal text-slate-500">
                        ({row.family})
                      </span>
                    </p>
                    {!showFixtureHeader && (
                      <SettlementLabel status={row.result} past />
                    )}
                  </div>
                  <p
                    className={`mt-1 text-xs leading-relaxed ${
                      rowBlockedReason
                        ? 'text-amber-700'
                        : row.qualified
                          ? 'text-emerald-800'
                          : 'text-slate-500'
                    }`}
                  >
                    {rowBlockedReason
                      ? `${decisionCopy} · Cannot add: ${rowBlockedReason}`
                      : decisionCopy}
                  </p>
                  {riskFlags.length > 0 && (
                    <p className="mt-1 flex flex-wrap items-center gap-1 text-[11px] leading-relaxed text-amber-800">
                      <span className="font-semibold">Risk flags:</span>
                      {riskFlags.map((flag) => (
                        <span
                          key={flag}
                          className="rounded-full border border-amber-200 bg-amber-50 px-1.5 py-0.5 font-medium"
                        >
                          {FLAG_LABELS[flag] ?? flag}
                        </span>
                      ))}
                    </p>
                  )}
                </div>

                <dl className="mt-2 grid grid-cols-2 gap-x-4 gap-y-2 border-t border-slate-100 pt-2 sm:grid-cols-3 xl:grid-cols-6">
                  <RecordField
                    label={
                      <>
                        {ODDS_FORMAT_HEADER[format]}{' '}
                        <InfoHint infoKey="archivedOdds" />
                      </>
                    }
                    align="right"
                    inline
                  >
                    <span
                      className="flex flex-col items-end whitespace-nowrap"
                      title={oddsTitle}
                    >
                      <span className="font-mono text-xs font-semibold tabular-nums text-slate-800">
                        {formatOddsValue(row.odds, format)}
                      </span>
                      <span className="text-[10px] tabular-nums text-slate-500">
                        {priceBook} · {priceAge}
                      </span>
                      {typeof row.market.closingOdds === 'number' && row.market.closingOdds > 1 && (
                        <span className={`text-[10px] tabular-nums ${row.odds > row.market.closingOdds ? 'text-emerald-700' : row.odds < row.market.closingOdds ? 'text-red-600' : 'text-slate-500'}`} title="Closing price">
                          close {formatOddsValue(row.market.closingOdds, format)} ({row.odds > row.market.closingOdds ? 'beat' : row.odds < row.market.closingOdds ? 'lost' : 'matched'})
                        </span>
                      )}
                    </span>
                  </RecordField>
                  <RecordField
                    label={
                      <>
                        Model win % <InfoHint infoKey="modelWin" />
                      </>
                    }
                    align="right"
                    inline
                  >
                    <span className="whitespace-nowrap font-mono text-xs tabular-nums text-slate-700">
                      {fmtPercent(row.modelProbability, 0)}
                    </span>
                  </RecordField>
                  <RecordField
                    label={
                      <>
                        Market fair % <InfoHint infoKey="marketFair" />
                      </>
                    }
                    align="right"
                    inline
                  >
                    <span className="whitespace-nowrap font-mono text-xs tabular-nums text-slate-600">
                      {fmtPercent(row.bookProbability, 0)}
                    </span>
                    {row.bookProbability && row.bookProbability > 0 && (
                      <span className="block text-[10px] tabular-nums text-slate-500">
                        fair {fmtOdds(100 / row.bookProbability)}
                      </span>
                    )}
                  </RecordField>
                  <RecordField
                    label={
                      <>
                        Edge (pp) <InfoHint infoKey="edgePp" />
                      </>
                    }
                    align="right"
                    inline
                  >
                    <span
                      className={`font-mono text-xs font-semibold tabular-nums ${edgeTone(
                        row.edgePts
                      )}`}
                    >
                      {fmtFixed(row.edgePts, 1, { sign: true })}
                    </span>
                    {row.edgePts !== null && row.edgePts > 0 && row.bookProbability && row.bookProbability > 0 && (
                      <span className="ml-1 text-[11px] font-medium text-emerald-700" title="Price is above no-vig fair odds">
                        +EV
                      </span>
                    )}
                  </RecordField>
                  <RecordField label="Stake" align="right" inline>
                    <span className="whitespace-nowrap font-mono text-xs tabular-nums text-slate-700">
                      {fmtFixed(DEFAULT_FRAMEWORK_CONFIG.standardStakeUnits, 0)}u
                    </span>
                  </RecordField>
                  <RecordField label="Qualification" align="right" inline>
                    <span
                      className={`whitespace-nowrap text-xs font-semibold ${
                        row.qualified ? 'text-emerald-700' : 'text-amber-700'
                      }`}
                    >
                      {row.qualified ? 'Qualified' : 'Not qualified'}
                    </span>
                  </RecordField>
                </dl>

                {hasResearchDetail && (
                  <details
                    data-research-detail
                    className="mt-2 rounded-lg border border-slate-100 bg-slate-50/60 px-2.5 py-1.5 text-xs text-slate-600"
                  >
                    <summary className="cursor-pointer select-none font-semibold text-slate-500 hover:text-slate-700">
                      Research detail
                    </summary>
                    <dl className="mt-2 grid grid-cols-2 gap-x-4 gap-y-2 sm:grid-cols-3">
                      {showConfidence && (
                        <div>
                          <dt className="text-[10px] font-medium uppercase tracking-wide text-slate-400">
                            Confidence
                          </dt>
                          <dd className="mt-0.5">
                            <ConfidenceBadge confidence={row.confidence} />
                          </dd>
                        </div>
                      )}
                      {familyByType && (
                        <div>
                          <dt className="text-[10px] font-medium uppercase tracking-wide text-slate-400">
                            Market ROI (settled)
                          </dt>
                          <dd className="mt-0.5">
                            <RoiValue
                              value={familyByType.get(row.marketType)?.roi ?? null}
                            />
                          </dd>
                        </div>
                      )}
                      {row.calibratedProbability != null && (
                        <div>
                          <dt className="text-[10px] font-medium uppercase tracking-wide text-slate-400">
                            Calibrated model
                          </dt>
                          <dd className="mt-0.5 font-mono tabular-nums">
                            {fmtPercent(row.calibratedProbability, 1)}
                          </dd>
                        </div>
                      )}
                      {row.usedProbability != null && (
                        <div>
                          <dt className="text-[10px] font-medium uppercase tracking-wide text-slate-400">
                            Used probability
                          </dt>
                          <dd className="mt-0.5 font-mono tabular-nums">
                            {fmtPercent(row.usedProbability, 1)}
                          </dd>
                        </div>
                      )}
                      {row.edgeUsedPts != null && (
                        <div>
                          <dt className="text-[10px] font-medium uppercase tracking-wide text-slate-400">
                            Used edge
                          </dt>
                          <dd className="mt-0.5 font-mono tabular-nums">
                            {fmtFixed(row.edgeUsedPts, 1, { sign: true })} pp
                          </dd>
                        </div>
                      )}
                    </dl>
                  </details>
                )}
              </div>
            </div>
          </RecordRow>
        );
      })}
    </RecordList>
  );
}
