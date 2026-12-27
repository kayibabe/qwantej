import { useState } from 'react';
import { Search } from 'lucide-react';
import {
  AdvancedFilters,
  FilterChipGroup,
  LeagueChips,
} from '../ui/Filters.tsx';
import type { SlateFilterState } from '../../utils/slateFilterState.ts';
import type {
  SlateFilterPresetId,
  SlateFilterPresetSelection,
} from '../../utils/slateFilterPresets.ts';
import {
  SLATE_FILTER_PRESETS,
  activeFilterCount,
} from '../../utils/slateFilterPresets.ts';
import {
  MARKET_FAIR_BANDS,
  type MarketFairBandId,
} from '../../utils/marketFairBands.ts';
import {
  ANGLE_FILTERS,
  COVER_FILTERS,
  KICKOFF_WINDOWS,
  MARKET_FILTERS,
  MODEL_EDGE_THRESHOLDS,
  NOTE_FILTERS,
  PROBABILITY_THRESHOLDS,
} from '../../utils/slateFilters.ts';
import type { AngleFilter } from '../../utils/slateFilters.ts';
import type { AngleConfidence } from '../../utils/recommendedAngle.ts';
import type { FixtureFacetCounts } from './types.ts';
import type { StatusFilter } from '../../utils/fixtureStatus.ts';
import {
  STATUS_FILTER_IDS,
  STATUS_FILTER_LABELS,
} from '../../utils/fixtureStatus.ts';
import type { FixtureSortKey } from '../../utils/fixtureSort.ts';
import { FIXTURE_SORT_CHOICES } from '../../utils/fixtureSort.ts';
import type { SortDirection } from '../../utils/tableSort.ts';
import { RecordSortControl } from '../ui/RecordList.tsx';
import { CONFIDENCE_FILTER_LABELS } from './fixtureShared.ts';

interface FixtureCounts {
  total: number;
  withOdds: number;
  upcoming: number;
  played: number;
  voided: number;
}

interface FixtureFiltersProps {
  filters: SlateFilterState;
  activePreset: SlateFilterPresetSelection;
  onPresetChange: (id: SlateFilterPresetSelection) => void;
  onUpdateFilters: (patch: Partial<SlateFilterState>) => void;
  onResetSlateFilters: () => void;
  hasSlateFilters: boolean;
  searchQuery: string;
  onSearchChange: (value: string) => void;
  leagueIds: string[];
  onToggleLeague: (name: string) => void;
  onClearLeagues: () => void;
  status: StatusFilter;
  onStatusChange: (value: StatusFilter) => void;
  sortKey: FixtureSortKey;
  sortDirection: SortDirection;
  onSortChange: (key: FixtureSortKey, direction: SortDirection) => void;
  counts: FixtureCounts;
  baseCount: number;
  competitions: ReadonlyArray<{ name: string; count: number }>;
  facetCounts: FixtureFacetCounts;
  minOdds: number;
  maxOdds: number;
  onToggleSelection: (key: string) => void;
}

/** Shared confidence-chip options for the angle, cover and note rows. */
function confidenceOptions(
  ids: readonly AngleFilter[],
  counts: Record<AngleConfidence, number>,
  baseCount: number
) {
  return ids.map((id) => ({
    id,
    label: CONFIDENCE_FILTER_LABELS[id],
    count: id === 'all' ? baseCount : counts[id],
  }));
}

/** Presets, primary search/status controls and progressively disclosed filters. */
export function FixtureFilters({
  filters,
  activePreset,
  onPresetChange,
  onUpdateFilters,
  onResetSlateFilters,
  hasSlateFilters,
  searchQuery,
  onSearchChange,
  leagueIds,
  onToggleLeague,
  onClearLeagues,
  status,
  onStatusChange,
  sortKey,
  sortDirection,
  onSortChange,
  counts,
  baseCount,
  competitions,
  facetCounts,
  minOdds,
  maxOdds,
  onToggleSelection,
}: FixtureFiltersProps) {
  const {
    angle: angleFilter,
    cover: coverFilter,
    note: noteFilter,
    marketType,
    marketSelections,
    marketFairBands,
    minProbability,
    minModelEdge,
    kickoffWindowHours,
  } = filters;

  // Competition and market chips are also advanced, but they live outside the
  // SlateFilterState keys that activeFilterCount knows about.
  const advancedActiveCount =
    activeFilterCount(filters, 'advanced') +
    (leagueIds.length === 0 ? 0 : 1) +
    (marketSelections.length > 0 ? 1 : 0) +
    (marketFairBands.length > 0 ? 1 : 0);

  const toggleFairBand = (id: MarketFairBandId) => {
    const next = marketFairBands.includes(id)
      ? marketFairBands.filter((band) => band !== id)
      : [...marketFairBands, id];
    onUpdateFilters({
      marketFairBands: MARKET_FAIR_BANDS.map((band) => band.id).filter((band) =>
        next.includes(band)
      ),
    });
  };
  const [advancedOpen, setAdvancedOpen] = useState(
    () => advancedActiveCount > 0
  );
  // A preset replaces the whole filter state, so applying one over manual
  // refinements asks first instead of silently discarding them.
  const [pendingPreset, setPendingPreset] =
    useState<SlateFilterPresetId | null>(null);
  const pendingPresetLabel = SLATE_FILTER_PRESETS.find(
    (preset) => preset.id === pendingPreset
  )?.label;

  const requestPreset = (id: SlateFilterPresetId) => {
    if (activePreset === 'custom' && id !== 'default') {
      setPendingPreset(id);
      return;
    }
    setPendingPreset(null);
    onPresetChange(id);
  };

  const statusCounts: Record<StatusFilter, number> = {
    all: counts.total,
    odds: counts.withOdds,
    upcoming: counts.upcoming,
    played: counts.played,
    void: counts.voided,
  };
  const statusOptions = STATUS_FILTER_IDS.map((id) => ({
    id,
    label: `${STATUS_FILTER_LABELS[id]} (${statusCounts[id]})`,
  }));

  return (
    <div id="slate-filters" className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
      <div className="space-y-3">
        {/* Presets are the fast path; every preset can still be refined below. */}
        <div className="min-w-0">
          <p className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-slate-500">
            Quick views
          </p>
          <div
            role="group"
            aria-label="Slate filter presets"
            className="flex flex-wrap items-center gap-1.5"
          >
            {SLATE_FILTER_PRESETS.map((preset) => (
              <button
                key={preset.id}
                type="button"
                onClick={() => requestPreset(preset.id)}
                aria-pressed={activePreset === preset.id}
                title={preset.description}
                className={`rounded-full border px-3 py-1.5 text-sm font-medium transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-700 ${
                  activePreset === preset.id
                    ? 'border-emerald-700 bg-emerald-700 text-white'
                    : 'border-slate-200 bg-white text-slate-600 hover:border-slate-300 hover:bg-slate-50 hover:text-slate-900'
                }`}
              >
                {preset.label}
              </button>
            ))}
            {activePreset === 'custom' && (
              <span className="rounded-full border border-amber-200 bg-amber-50 px-2.5 py-1.5 text-xs font-semibold text-amber-800">
                Custom
              </span>
            )}
          </div>
          {pendingPreset && activePreset === 'custom' && (
            <div
              role="status"
              className="mt-2 flex flex-wrap items-center gap-2 rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-1.5 text-xs text-amber-900"
            >
              <span>
                Replace your custom filters with “{pendingPresetLabel}”?
              </span>
              <button
                type="button"
                onClick={() => {
                  onPresetChange(pendingPreset);
                  setPendingPreset(null);
                }}
                className="font-semibold underline underline-offset-2 hover:text-amber-950 cursor-pointer"
              >
                Apply
              </button>
              <button
                type="button"
                onClick={() => setPendingPreset(null)}
                className="text-amber-800 hover:text-amber-950 cursor-pointer"
              >
                Cancel
              </button>
            </div>
          )}
        </div>

        <div className="flex flex-col gap-3 sm:flex-row">
          <div className="relative flex-1">
            <Search
              className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-600"
              aria-hidden="true"
            />
            <input
              type="search"
              value={searchQuery}
              onChange={(event) => onSearchChange(event.target.value)}
              placeholder="Search team, league, country or venue…"
              aria-label="Search this matchday"
              className="h-10 w-full rounded-lg border border-slate-200 bg-slate-50 pl-9 pr-3 text-sm text-slate-900 placeholder:text-slate-600 focus:border-emerald-700 focus:bg-white focus:outline-none focus:ring-2 focus:ring-emerald-700/20"
            />
          </div>
          <div className="shrink-0">
            <RecordSortControl
              value={sortKey}
              direction={sortDirection}
              choices={FIXTURE_SORT_CHOICES}
              onChange={(key, direction) =>
                onSortChange(key as FixtureSortKey, direction)
              }
            />
          </div>
        </div>

        <div className="min-w-0">
          <p className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-slate-500">
            Match status
          </p>
          <div role="group" aria-label="Filter by match status" className="flex flex-wrap gap-1.5">
            {statusOptions.map((option) => (
              <button
                key={option.id}
                type="button"
                onClick={() => onStatusChange(option.id)}
                aria-pressed={status === option.id}
                className={`whitespace-nowrap rounded-md px-3 py-1.5 text-sm font-medium transition-colors cursor-pointer ${
                  status === option.id
                    ? 'bg-emerald-700 text-white'
                    : 'bg-slate-100 text-slate-600 hover:bg-slate-200 hover:text-slate-900'
                }`}
              >
                {option.label}
              </button>
            ))}
          </div>
        </div>

        <FilterChipGroup
          label="Market win probability"
          ariaLabel="Filter by market win probability"
          options={PROBABILITY_THRESHOLDS.map((threshold) => ({
            id: String(threshold),
            label: threshold === 0 ? 'Any' : `≥${threshold}%`,
          }))}
          value={String(minProbability)}
          onChange={(value) => onUpdateFilters({ minProbability: Number(value) })}
        />

        <AdvancedFilters
          id="slate-advanced-filters"
          open={advancedOpen}
          onToggle={() => setAdvancedOpen((open) => !open)}
          activeCount={advancedActiveCount}
        >
          <div className="min-w-0">
            <p className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-slate-500">
              Competition
            </p>
            <LeagueChips
              competitions={competitions}
              value={leagueIds}
              onToggle={onToggleLeague}
              onClear={onClearLeagues}
            />
          </div>

          <FilterChipGroup
            label="Pick confidence"
            ariaLabel="Filter by the recommended pick's confidence band"
            tone="angle"
            value={angleFilter}
            onChange={(value) => onUpdateFilters({ angle: value })}
            options={confidenceOptions(
              ANGLE_FILTERS,
              facetCounts.angles,
              baseCount
            )}
          />
          <FilterChipGroup
            label="Cover confidence"
            ariaLabel="Filter by alternative-cover confidence"
            tone="cover"
            value={coverFilter}
            onChange={(value) => onUpdateFilters({ cover: value })}
            options={confidenceOptions(
              COVER_FILTERS,
              facetCounts.covers,
              baseCount
            )}
          />
          <FilterChipGroup
            label="Note confidence"
            ariaLabel="Filter by research-note confidence"
            tone="note"
            value={noteFilter}
            onChange={(value) => onUpdateFilters({ note: value })}
            options={confidenceOptions(
              NOTE_FILTERS,
              facetCounts.notes,
              baseCount
            )}
          />

          <div className="min-w-0">
            <div className="mb-1.5 flex items-center justify-between gap-2">
              <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                Market selection
              </p>
              {(marketSelections.length > 0 || marketFairBands.length > 0) && (
                <button
                  type="button"
                  onClick={() =>
                    onUpdateFilters({
                      marketSelections: [],
                      marketFairBands: [],
                      marketType: 'all',
                    })
                  }
                  className="text-xs font-semibold text-emerald-800 underline underline-offset-2 hover:text-emerald-900 cursor-pointer"
                >
                  Clear markets
                </button>
              )}
            </div>
            <div
              role="group"
              aria-label="Filter by market selection"
              className="flex flex-wrap items-center gap-1"
            >
              <button
                type="button"
                onClick={() => onUpdateFilters({ marketSelections: [], marketType: 'all' })}
                aria-pressed={marketSelections.length === 0 && marketType === 'all'}
                className={`rounded border px-1.5 py-1 text-xs font-semibold transition-colors cursor-pointer ${
                  marketSelections.length === 0 && marketType === 'all'
                    ? 'border-slate-900 bg-slate-900 text-white'
                    : 'border-slate-200 bg-white text-slate-600 hover:border-slate-300 hover:bg-slate-50'
                }`}
              >
                All <span className="font-mono tabular-nums opacity-70">{baseCount}</span>
              </button>
              {MARKET_FILTERS.map((selection) => {
                const active = marketSelections.includes(selection.key);
                return (
                  <button
                    key={selection.key}
                    type="button"
                    onClick={() => onToggleSelection(selection.key)}
                    aria-pressed={active}
                    title={selection.marketType}
                    className={`inline-flex items-center gap-1 rounded border px-1.5 py-1 text-xs font-medium transition-colors cursor-pointer ${
                      active
                        ? 'border-emerald-700 bg-emerald-700 text-white'
                        : 'border-slate-200 bg-white text-slate-600 hover:border-slate-300 hover:bg-slate-50'
                    }`}
                  >
                    <span>{selection.label}</span>
                    <span className="font-mono tabular-nums opacity-70">
                      {facetCounts.selections[selection.key] ?? 0}
                    </span>
                  </button>
                );
              })}
            </div>
            <div className="mt-2 min-w-0">
              <p className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                Goals market fair % band
              </p>
              <div
                role="group"
                aria-label="Filter Goals selections by market fair probability band"
                className="flex flex-wrap items-center gap-1"
              >
                <button
                  type="button"
                  onClick={() => onUpdateFilters({ marketFairBands: [] })}
                  aria-pressed={marketFairBands.length === 0}
                  className={`rounded border px-1.5 py-1 text-xs font-semibold transition-colors cursor-pointer ${
                    marketFairBands.length === 0
                      ? 'border-slate-900 bg-slate-900 text-white'
                      : 'border-slate-200 bg-white text-slate-600 hover:border-slate-300 hover:bg-slate-50'
                  }`}
                >
                  Any
                </button>
                {MARKET_FAIR_BANDS.map((band) => {
                  const active = marketFairBands.includes(band.id);
                  return (
                    <button
                      key={band.id}
                      type="button"
                      onClick={() => toggleFairBand(band.id)}
                      aria-pressed={active}
                      className={`inline-flex items-center gap-1 rounded border px-1.5 py-1 text-xs font-medium transition-colors cursor-pointer ${
                        active
                          ? 'border-emerald-700 bg-emerald-700 text-white'
                          : 'border-slate-200 bg-white text-slate-600 hover:border-slate-300 hover:bg-slate-50'
                      }`}
                    >
                      <span>{band.label}</span>
                      <span className="font-mono tabular-nums opacity-70">
                        {facetCounts.fairBands[band.id] ?? 0}
                      </span>
                    </button>
                  );
                })}
              </div>
              <p className="mt-1 text-[11px] leading-snug text-slate-500">
                De-vigged Market fair %. Narrows Goals selections only; other
                market families stay.
              </p>
            </div>
          </div>

          <div className="min-w-0">
            <p className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-slate-500">
              Price band · decimal odds
            </p>
            <div className="flex items-center gap-1.5">
              <input
                type="number"
                inputMode="decimal"
                min="1"
                step="0.05"
                value={filters.minOddsInput}
                onChange={(event) => onUpdateFilters({ minOddsInput: event.target.value })}
                placeholder="Min"
                aria-label="Minimum decimal odds"
                className="h-8 w-20 rounded-md border border-slate-200 bg-white px-2 text-sm font-mono tabular-nums text-slate-900 placeholder:text-slate-600 focus:outline-none focus:ring-2 focus:ring-emerald-700/20 focus:border-emerald-700"
              />
              <span className="text-sm text-slate-600" aria-hidden="true">
                to
              </span>
              <input
                type="number"
                inputMode="decimal"
                min="1"
                step="0.05"
                value={filters.maxOddsInput}
                onChange={(event) => onUpdateFilters({ maxOddsInput: event.target.value })}
                placeholder="Max"
                aria-label="Maximum decimal odds"
                className="h-8 w-20 rounded-md border border-slate-200 bg-white px-2 text-sm font-mono tabular-nums text-slate-900 placeholder:text-slate-600 focus:outline-none focus:ring-2 focus:ring-emerald-700/20 focus:border-emerald-700"
              />
              {(filters.minOddsInput !== '' || filters.maxOddsInput !== '') && (
                <button
                  type="button"
                  onClick={() => onUpdateFilters({ minOddsInput: '', maxOddsInput: '' })}
                  className="rounded px-2 py-1 text-xs font-medium text-slate-500 hover:text-slate-900 cursor-pointer"
                >
                  Any
                </button>
              )}
            </div>
          </div>

          <FilterChipGroup
            label="Model edge · 1X2"
            ariaLabel="Filter by model edge over the book"
            options={MODEL_EDGE_THRESHOLDS.map((threshold) => ({
              id: String(threshold),
              label: threshold === 0 ? 'Any' : `≥${threshold} pts`,
              count: threshold > 0 ? facetCounts.modelEdges[threshold] : undefined,
            }))}
            value={String(minModelEdge)}
            onChange={(value) => onUpdateFilters({ minModelEdge: Number(value) })}
          />

          <FilterChipGroup
            label="Kickoff window"
            ariaLabel="Filter by kickoff window"
            options={KICKOFF_WINDOWS.map((hours) => ({
              id: String(hours),
              label: hours === 0 ? 'Any' : `Next ${hours}h`,
            }))}
            value={String(kickoffWindowHours)}
            onChange={(value) => onUpdateFilters({ kickoffWindowHours: Number(value) })}
          />
          <p className="-mt-1 text-xs leading-snug text-slate-600">
            Counted from now; live matches excluded.
          </p>
        </AdvancedFilters>
      </div>

      <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-3">
        <p className="max-w-2xl text-xs leading-relaxed text-slate-500">
          Win probability is margin-adjusted; model edge is model 1X2 minus the
          de-vigged book.
          {(minOdds > 0 || maxOdds > 0) && ` Odds band: ${minOdds || 'any'}–${maxOdds || 'any'}.`}
        </p>
        {hasSlateFilters && (
          <button
            type="button"
            onClick={onResetSlateFilters}
            className="shrink-0 text-xs font-semibold text-emerald-800 underline underline-offset-2 hover:text-emerald-900 cursor-pointer"
          >
            Reset all filters
          </button>
        )}
      </div>
    </div>
  );
}
