import { useMemo, useState } from 'react';
import type { Fixture } from '../../types/fixtures.ts';
import type { ScoredPickRow } from '../../utils/slateDesk.ts';
import { scoreLabel } from '../../utils/slateDesk.ts';
import { fmtFixed } from '../../utils/format.ts';
import { ODDS_FORMAT_HEADER, formatOddsValue } from '../../utils/oddsFormat.ts';
import {
  SORT_ASC,
  SORT_DESC,
  sortRows,
  type SortAccessors,
  type SortState,
} from '../../utils/tableSort.ts';
import {
  RecordList,
  RecordRow,
  RecordSortControl,
  type RecordSortChoice,
} from '../ui/RecordList.tsx';
import { useOddsFormat } from '../ui/OddsFormat.tsx';
import { EmptyState } from '../ui/States.tsx';
import { SettlementLabel } from '../SettlementLabel.tsx';
import { FixtureStateBadge, kickoffLabel } from './deskShared.tsx';

/**
 * The matchday register: one row per fixture with the model's strongest pick.
 *
 * Shared by the dashboard (a short preview) and the Fixtures page (the full
 * register), so the same fixture always reads the same in both places.
 */

interface RegisterRow {
  fixture: Fixture;
  pick: ScoredPickRow | null;
}

interface FixtureRegisterTableProps {
  fixtures: Fixture[];
  bestPicks: Map<string, ScoredPickRow>;
  caption: string;
  /** Opens the full match-detail stack for one fixture. */
  onOpenFixture?: (fixture: Fixture) => void;
}

const REGISTER_ACCESSORS: SortAccessors<RegisterRow> = {
  kickoff: ({ fixture }) => fixture.kickoffTimestamp ?? null,
  fixture: ({ fixture }) => `${fixture.homeTeam} ${fixture.awayTeam}`,
  pick: ({ pick }) => pick?.edgePts ?? null,
  odds: ({ pick }) => pick?.odds ?? null,
  league: ({ fixture }) => `${fixture.country} ${fixture.competition}`,
};

const REGISTER_SORT_CHOICES: ReadonlyArray<RecordSortChoice> = [
  { key: 'default', label: 'Slate order', defaultDirection: SORT_ASC },
  { key: 'kickoff', label: 'Kick-off', defaultDirection: SORT_ASC },
  { key: 'fixture', label: 'Fixture', defaultDirection: SORT_ASC },
  { key: 'pick', label: 'Model pick edge', defaultDirection: SORT_DESC },
  { key: 'odds', label: 'Odds', defaultDirection: SORT_DESC },
  { key: 'league', label: 'League', defaultDirection: SORT_ASC },
];

function registerRows(
  fixtures: Fixture[],
  bestPicks: Map<string, ScoredPickRow>
): RegisterRow[] {
  return [...fixtures]
    .sort(
      (a, b) =>
        (a.kickoffTimestamp ?? Number.MAX_SAFE_INTEGER) -
        (b.kickoffTimestamp ?? Number.MAX_SAFE_INTEGER)
    )
    .map((fixture) => ({ fixture, pick: bestPicks.get(fixture.id) ?? null }));
}

function edgeTone(edgePts: number | null | undefined): string {
  if (edgePts === null || edgePts === undefined) return 'text-slate-500';
  if (edgePts > 0) return 'text-emerald-700';
  if (edgePts < 0) return 'text-red-600';
  return 'text-slate-600';
}

export function FixtureRegisterTable({
  fixtures,
  bestPicks,
  caption,
  onOpenFixture,
}: FixtureRegisterTableProps) {
  const format = useOddsFormat();
  // The shared slate sort already ordered the rows before they reached this
  // table; a header click is a local refinement on top of that order.
  const [sort, setSort] = useState<SortState>({
    key: null,
    direction: SORT_ASC,
  });
  const rows = useMemo(
    () => registerRows(fixtures, bestPicks),
    [fixtures, bestPicks]
  );
  const sortedRows = useMemo(
    () => sortRows(rows, sort, REGISTER_ACCESSORS),
    [rows, sort]
  );

  if (rows.length === 0) {
    return (
      <EmptyState
        title="No fixtures match these filters"
        description="Clear the shared slate filters, or loosen the league, status or search scope, to see fixtures."
      />
    );
  }

  return (
    <div className="flex w-full flex-1 flex-col gap-2">
      <div className="flex justify-end px-1">
        <RecordSortControl
          value={sort.key ?? 'default'}
          direction={sort.direction}
          choices={REGISTER_SORT_CHOICES}
          onChange={(key, direction) =>
            setSort({ key: key === 'default' ? null : key, direction })
          }
        />
      </div>

      <RecordList ariaLabel={caption} className="flex-1">
        {sortedRows.map(({ fixture, pick }) => {
          const fixtureLabel = `${fixture.homeTeam} v ${fixture.awayTeam}`;
          const score = scoreLabel(fixture);
          const oddsTitle = pick
            ? `${
                pick.bookmaker ? `${pick.bookmaker} · ` : ''
              }Snapshot price, not live`
            : undefined;
          return (
            <RecordRow key={fixture.id} data-fixture-row>
              <div className="min-w-0">
                <div className="grid grid-cols-1 gap-x-4 gap-y-1 text-sm text-slate-700 xl:grid-cols-[minmax(0,1.6fr)_minmax(0,1.8fr)_minmax(10rem,0.9fr)_minmax(8rem,0.7fr)_minmax(8rem,0.8fr)] xl:items-start">
                  <div className="min-w-0">
                    {onOpenFixture ? (
                      <button
                        type="button"
                        onClick={() => onOpenFixture(fixture)}
                        title="Open match detail"
                        className="min-w-0 break-words text-left font-semibold text-slate-900 underline-offset-2 hover:text-emerald-800 hover:underline cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-700"
                      >
                        {fixtureLabel}
                      </button>
                    ) : (
                      <span className="min-w-0 break-words font-semibold text-slate-900">
                        {fixtureLabel}
                      </span>
                    )}
                    <p className="mt-1 break-words text-xs text-slate-500">
                      {kickoffLabel(fixture.kickoffTime)} · {fixture.country} · {fixture.competition}
                      {(fixture.venue || fixture.referee) && (
                        <> · {[fixture.venue, fixture.referee ? `Referee: ${fixture.referee}` : null].filter(Boolean).join(' · ')}</>
                      )}
                    </p>
                  </div>

                  <div className="min-w-0 break-words">
                    <span className="text-slate-500">Model pick:</span>{' '}
                    {pick ? (
                      <>
                        <span className="font-medium text-slate-900" title={pick.market.rationale || undefined}>
                          {pick.selectionLabel}
                        </span>{' '}
                        <span className="text-slate-500">({pick.family} · </span>
                        <SettlementLabel status={pick.result} past />
                        <span className="text-slate-500">)</span>
                      </>
                    ) : (
                      <span className="text-slate-500">No pick</span>
                    )}
                  </div>

                  <div className="min-w-0">
                    <span className="text-slate-500">{ODDS_FORMAT_HEADER[format]} odds:</span>{' '}
                    <span className="font-mono tabular-nums text-slate-700" title={oddsTitle}>
                      {formatOddsValue(pick?.odds ?? null, format)}
                    </span>
                  </div>

                  <div className="min-w-0">
                    <span className="text-slate-500">Edge (pp):</span>{' '}
                    <span className={`font-mono font-semibold tabular-nums ${edgeTone(pick?.edgePts)}`}>
                      {pick?.edgePts !== null && pick?.edgePts !== undefined ? fmtFixed(pick.edgePts, 1, { sign: true }) : '\u2014'}
                    </span>
                  </div>

                  <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 xl:justify-end">
                    {score && (
                      <span className="whitespace-nowrap font-mono font-semibold tabular-nums text-slate-700">
                        {score}
                      </span>
                    )}
                    <FixtureStateBadge fixture={fixture} />
                  </div>
                </div>
              </div>
            </RecordRow>
          );
        })}
      </RecordList>
    </div>
  );
}
