import { useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { LayoutList, Rows3, Search } from 'lucide-react';
import type { AccaStrategy, Fixture } from '../../types/fixtures.ts';
import type { ScoredPickRow } from '../../utils/slateDesk.ts';
import { competitionCounts } from '../../utils/slateDesk.ts';
import type { SlateFilterState } from '../../utils/slateFilterState.ts';
import { DEFAULT_SLATE_FILTER_STATE } from '../../utils/slateFilterState.ts';
import {
  boardMarketPool,
  countSlateFilters,
  matchesSlateFilters,
  toSlateFilters,
} from '../../utils/slateFilters.ts';
import { buildRecommendedAngle } from '../../utils/recommendedAngle.ts';
import { OddsFormatToggle } from '../ui/OddsFormat.tsx';
import { LeagueChips } from '../ui/Filters.tsx';
import { LIST_PAGE_SIZE, ShowMoreFooter } from '../ui/ShowMoreFooter.tsx';
import { FixtureRegisterTable } from './FixtureRegisterTable.tsx';
import {
  STATUS_FILTER_IDS,
  STATUS_FILTER_LABELS,
  matchesStatusFilter,
} from '../../utils/fixtureStatus.ts';
import type { StatusFilter } from '../../utils/fixtureStatus.ts';
import { sortFixtures } from '../../utils/fixtureSort.ts';
import { SlateHeader, shouldOfferRecapture } from '../fixtures/SlateHeader.tsx';
import type { SlateHeaderProps } from '../fixtures/SlateHeader.tsx';

interface FixtureRegisterViewProps {
  fixtures: Fixture[];
  bestPicks: Map<string, ScoredPickRow>;
  strategy: AccaStrategy;
  /** Shared slate filters: the same store the card board and Picks read. */
  filters: SlateFilterState;
  onFiltersChange: (next: SlateFilterState) => void;
  /** Header values shared with the card board; this page supplies the counts. */
  slateHeaderProps: Omit<
    SlateHeaderProps,
    'resultCount' | 'totalCount' | 'showRecapture'
  >;
  /** The rich card board, offered as an alternate read of the same slate. */
  boardView?: ReactNode;
  /** Opens the full match-detail stack for one fixture. */
  onOpenFixture?: (fixture: Fixture) => void;
}

export function FixtureRegisterView({
  fixtures,
  bestPicks,
  strategy,
  filters,
  onFiltersChange,
  slateHeaderProps,
  boardView,
  onOpenFixture,
}: FixtureRegisterViewProps) {
  const [visibleLimit, setVisibleLimit] = useState(LIST_PAGE_SIZE);

  const competitions = useMemo(() => competitionCounts(fixtures), [fixtures]);
  const slateFilters = useMemo(() => toSlateFilters(filters), [filters]);
  // Search, league and match state live in the shared filter state alongside
  // the slate chips, so the count reflects every narrowing dimension and the
  // register and card board can never diverge on what is filtered.
  const activeSlateFilters =
    countSlateFilters(slateFilters) +
    (filters.leagueIds.length > 0 ? 1 : 0) +
    (filters.status !== 'all' ? 1 : 0) +
    (filters.search.trim() ? 1 : 0);

  // The register is the board's sibling, not a separate silo: the same shared
  // filters (search, league, status, markets, floors) narrow both.
  const filtered = useMemo(() => {
    const query = filters.search.trim().toLowerCase();
    const now = Date.now();
    const rows = fixtures.filter((fixture) => {
      if (!matchesStatusFilter(fixture, filters.status)) return false;
      if (
        filters.leagueIds.length > 0 &&
        !filters.leagueIds.includes(fixture.competition)
      ) {
        return false;
      }
      if (query) {
        const haystack = [
          fixture.homeTeam,
          fixture.awayTeam,
          fixture.competition,
          fixture.country,
          fixture.venue ?? '',
        ]
          .join(' ')
          .toLowerCase();
        if (!haystack.includes(query)) return false;
      }
      const angle = buildRecommendedAngle(
        fixture,
        strategy,
        boardMarketPool(fixture, slateFilters)
      );
      return matchesSlateFilters(fixture, slateFilters, angle, now);
    });
    return sortFixtures(rows, {
      key: filters.sortKey,
      direction: filters.sortDirection,
    });
  }, [fixtures, filters, slateFilters, strategy]);

  const shown = filtered.slice(0, visibleLimit);

  const updateFilter = (apply: () => void) => {
    apply();
    setVisibleLimit(LIST_PAGE_SIZE);
  };

  const setShared = (patch: Partial<SlateFilterState>) => {
    updateFilter(() => onFiltersChange({ ...filters, ...patch }));
  };

  const boardMode = filters.fixtureView === 'board' && boardView !== undefined;
  const showRecapture = shouldOfferRecapture(
    fixtures,
    slateHeaderProps.slateSource,
    slateHeaderProps.onRecapturePrices
  );

  return (
    <section aria-label="Fixture register" className="space-y-4">
      {/* The card board carries its own copy of this header, so the register
          only renders it in register mode instead of stacking a second,
          differently-worded title on top of the board. */}
      {!boardMode && (
        <SlateHeader
          {...slateHeaderProps}
          showRecapture={showRecapture}
          resultCount={filtered.length}
          totalCount={fixtures.length}
        />
      )}

      <div className="flex flex-wrap items-center gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2.5">
        {!boardMode && (
          <>
            <label className="relative min-w-[13rem] flex-1">
              <span className="sr-only">Search fixtures</span>
              <Search
                className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400"
                aria-hidden="true"
              />
              <input
                type="search"
                value={filters.search}
                onChange={(event) => setShared({ search: event.target.value })}
                placeholder="Search fixtures"
                aria-label="Search fixtures"
                className="h-9 w-full rounded-lg border border-slate-200 bg-white pl-8 pr-3 text-sm text-slate-800 placeholder:text-slate-400 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-700"
              />
            </label>
            <div className="w-full">
              <LeagueChips
                competitions={competitions}
                value={filters.leagueIds}
                onToggle={(name) =>
                  setShared({
                    leagueIds: filters.leagueIds.includes(name)
                      ? filters.leagueIds.filter((item) => item !== name)
                      : [...filters.leagueIds, name],
                  })
                }
                onClear={() => setShared({ leagueIds: [] })}
              />
            </div>
            <select
              value={filters.status}
              onChange={(event) =>
                setShared({ status: event.target.value as StatusFilter })
              }
              aria-label="Filter by fixture state"
              className="h-9 rounded-lg border border-slate-200 bg-white px-2.5 text-sm text-slate-700 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-700"
            >
              {STATUS_FILTER_IDS.map((id) => (
                <option key={id} value={id}>
                  {STATUS_FILTER_LABELS[id]}
                </option>
              ))}
            </select>
          </>
        )}

        <div className="ml-auto">
          <OddsFormatToggle />
        </div>

        {boardView && (
          <div
            role="group"
            aria-label="Fixture view"
            className="flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 p-0.5"
          >
            <button
              type="button"
              aria-pressed={filters.fixtureView === 'register'}
              onClick={() => setShared({ fixtureView: 'register' })}
              className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-semibold transition-colors cursor-pointer ${
                filters.fixtureView === 'register'
                  ? 'bg-white text-emerald-800 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Rows3 className="h-3.5 w-3.5" aria-hidden="true" />
              Register
            </button>
            <button
              type="button"
              aria-pressed={filters.fixtureView === 'board'}
              onClick={() => setShared({ fixtureView: 'board' })}
              className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-semibold transition-colors cursor-pointer ${
                filters.fixtureView === 'board'
                  ? 'bg-white text-emerald-800 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <LayoutList className="h-3.5 w-3.5" aria-hidden="true" />
              Card board
            </button>
          </div>
        )}
      </div>

      {!boardMode && activeSlateFilters > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-900">
          <span>
            {activeSlateFilters} shared slate{' '}
            {activeSlateFilters === 1 ? 'filter' : 'filters'} active
          </span>
          <button
            type="button"
            onClick={() =>
              onFiltersChange({
                ...DEFAULT_SLATE_FILTER_STATE,
                // Clearing filters is not a reason to reorder the list or
                // bounce the user back to the card board.
                sortKey: filters.sortKey,
                sortDirection: filters.sortDirection,
                fixtureView: filters.fixtureView,
              })
            }
            className="font-semibold underline underline-offset-2 hover:text-emerald-950 cursor-pointer"
          >
            Clear
          </button>
        </div>
      )}

      {boardMode ? (
        boardView
      ) : (
        <>
          <FixtureRegisterTable
            fixtures={shown}
            bestPicks={bestPicks}
            caption="Matchday fixture register"
            onOpenFixture={onOpenFixture}
          />
          <ShowMoreFooter
            shown={Math.min(visibleLimit, filtered.length)}
            total={filtered.length}
            noun="fixtures"
            onShowMore={() =>
              setVisibleLimit((current) => current + LIST_PAGE_SIZE)
            }
            onShowAll={() => setVisibleLimit(filtered.length)}
          />
        </>
      )}
    </section>
  );
}
