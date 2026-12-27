import type { ReactNode } from 'react';
import type { Fixture } from '../../types/fixtures.ts';
import type { FamilyRecord, ScoredPickRow } from '../../utils/slateDesk.ts';
import { ticketPolicyFor } from '../../utils/marketPolicy.ts';
import { frameworkDecisionCopy } from '../../utils/frameworkCopy.ts';
import { fmtClockTime, fmtFixed, fmtPercent } from '../../utils/format.ts';
import { ODDS_FORMAT_HEADER, formatOddsValue } from '../../utils/oddsFormat.ts';
import { InfoHint } from '../ui/DataCard.tsx';
import { useOddsFormat } from '../ui/OddsFormat.tsx';
import {
  RecordField,
  RecordList,
  RecordRow,
} from '../ui/RecordList.tsx';
import { SettlementLabel } from '../SettlementLabel.tsx';
import { ConfidenceBadge, kickoffLabel, RoiValue } from './deskShared.tsx';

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

function edgeTone(edgePts: number | null): string {
  if (edgePts === null) return 'text-slate-500';
  if (edgePts > 0) return 'text-emerald-700';
  if (edgePts < 0) return 'text-red-600';
  return 'text-slate-600';
}

/**
 * Responsive pick rows shared by the dashboard preview and the Picks page.
 * Each row lays its metrics out as labelled fields, so nothing needs a
 * horizontal scrollbar or hides behind a collapsed detail row. The leading
 * control is the only thing outside the content column: every line of text
 * shares one left edge.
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

  const statsGrid =
    showConfidence || familyByType
      ? 'grid-cols-2 sm:grid-cols-3 xl:grid-cols-6'
      : 'grid-cols-2 sm:grid-cols-4';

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
        const oddsTitle = `${
          row.bookmaker ? `${row.bookmaker} · ` : ''
        }Captured ${
          row.pricedAt
            ? `${fmtClockTime(row.pricedAt)} ${kickoffZone}`
            : 'at snapshot'
        } · snapshot price, not live`;
        return (
          <RecordRow key={row.key} data-pick-row>
            <div className="flex items-start gap-2.5">
              {leading && <div className="shrink-0 pt-0.5">{leading}</div>}
              <div className="min-w-0 flex-1">
                {showFixtureHeader && (
                <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-2">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-500">
                      <span className="whitespace-nowrap font-mono tabular-nums text-slate-600">
                        {kickoffLabel(row.kickoffTime, kickoffZone)}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>{row.fixture.competition}</span>
                      {row.score && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="whitespace-nowrap font-mono tabular-nums text-slate-700">
                            {row.score}
                          </span>
                        </>
                      )}
                      <span aria-hidden="true">·</span>
                      <span>{row.state}</span>
                    </div>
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
                    {onOpenFixture && (
                      <button
                        type="button"
                        onClick={() => onOpenFixture(row.fixture)}
                        aria-label={`Open match detail for ${fixtureLabel}`}
                        className="sm:hidden rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-700"
                      >
                        Open match
                      </button>
                    )}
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
                        ({row.family}
                        {!row.qualified && (
                          <>
                            {' · '}
                            <span className="font-semibold text-amber-700">
                              {row.frameworkStatus.replace('_', ' ').toLowerCase()}
                            </span>
                          </>
                        )}
                        )
                      </span>
                    </p>
                    {!showFixtureHeader && (
                      <SettlementLabel status={row.result} past />
                    )}
                  </div>
                  {rowBlockedReason && (
                    <p className="mt-1 text-xs leading-relaxed text-amber-700">
                      {rowBlockedReason}
                    </p>
                  )}
                  {!row.qualified && frameworkReasons.length > 0 && (
                    <p className="mt-1 text-xs leading-relaxed text-slate-500">
                      {frameworkDecisionCopy(row.frameworkStatus, frameworkReasons)}
                    </p>
                  )}
                </div>

                <dl
                  className={`mt-2 grid gap-x-4 gap-y-2 border-t border-slate-100 pt-2 sm:gap-x-6 ${statsGrid}`}
                >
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
                    {/* Bookmaker and capture time stay in the title: the
                        visible row keeps one aligned value per field. */}
                    <span
                      className="whitespace-nowrap font-mono text-xs font-semibold tabular-nums text-slate-700"
                      title={oddsTitle}
                    >
                      {formatOddsValue(row.odds, format)}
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
                    <span className="whitespace-nowrap font-mono text-xs tabular-nums text-slate-600">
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
                  </RecordField>
                  {showConfidence && (
                    <RecordField label="Confidence" align="right" inline>
                      <ConfidenceBadge confidence={row.confidence} />
                    </RecordField>
                  )}
                  {familyByType && (
                    <RecordField label="Market ROI" align="right" inline>
                      <RoiValue
                        value={familyByType.get(row.marketType)?.roi ?? null}
                      />
                    </RecordField>
                  )}
                </dl>
              </div>
            </div>
          </RecordRow>
        );
      })}
    </RecordList>
  );
}
