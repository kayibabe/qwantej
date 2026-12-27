import { useEffect, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { ArrowRight, ChevronDown, ChevronRight, Search, SlidersHorizontal } from 'lucide-react';
import type { AccaLeg, Fixture, MarketOption } from '../../types/fixtures.ts';
import type { FamilyRecord, ScoredPickRow } from '../../utils/slateDesk.ts';
import {
  MARKET_FAMILY_ORDER,
  countQualifiedPicks,
  filterScoredPicks,
  marketFamilyLabel,
  rankScoredPicks,
  scoredPickFacets,
} from '../../utils/slateDesk.ts';
import {
  MARKET_FAIR_BANDS,
  type MarketFairBandId,
} from '../../utils/marketFairBands.ts';
import { MARKET_FILTERS, PROBABILITY_THRESHOLDS } from '../../utils/slateFilters.ts';
import {
  ODDS_BAND_CHIPS,
  PROBABILITY_BASES,
  type ProbabilityBasis,
  type SlateFilterState,
} from '../../utils/slateFilterState.ts';
import { calculateTotalOdds } from '../../utils/accaMath.ts';
import { ticketPolicyFor } from '../../utils/marketPolicy.ts';
import { isPreMatchFixture } from '../../utils/priceQuality.ts';
import { matchesStatusFilter } from '../../utils/fixtureStatus.ts';
import { fmtCount, fmtFixed, fmtPercent } from '../../utils/format.ts';
import { formatOddsValue } from '../../utils/oddsFormat.ts';
import {
  BTTS_SWEETSPOT_RULE,
  bttsSweetspotRuleLabel,
  isBttsSweetspotPick,
} from '../../utils/bttsSweetspot.ts';
import {
  SORT_ASC,
  SORT_DESC,
  sortRows,
  type SortAccessors,
  type SortState,
} from '../../utils/tableSort.ts';
import { PageHeader } from '../ui/PageHeader.tsx';
import { TabNav } from '../ui/TabNav.tsx';
import { AdvancedFilters, FilterChipGroup } from '../ui/Filters.tsx';
import { InfoHint } from '../ui/DataCard.tsx';
import {
  RecordSortControl,
  type RecordSortChoice,
} from '../ui/RecordList.tsx';
import { OddsFormatToggle, useOddsFormat } from '../ui/OddsFormat.tsx';
import { LIST_PAGE_SIZE, ShowMoreFooter } from '../ui/ShowMoreFooter.tsx';
import { ScoredPickList } from './ScoredPickList.tsx';
import { kickoffLabel } from './deskShared.tsx';

interface ScoredPicksViewProps {
  rows: ScoredPickRow[];
  familyRecords: FamilyRecord[];
  /** Shared slate filters: the same store the card board reads and writes. */
  filters: SlateFilterState;
  onFiltersChange: (next: SlateFilterState) => void;
  selectedLegs: AccaLeg[];
  onToggleMarket: (fixture: Fixture, market: MarketOption) => void;
  onOpenTicket: () => void;
  onClearLegs?: () => void;
  /** Opens the full match-detail stack for one fixture. */
  onOpenFixture?: (fixture: Fixture) => void;
  /** The audited shortlist, offered as an alternate read of the same market. */
  shortlistView?: ReactNode;
}

type PickMode = 'scored' | 'shortlist';

const PICK_FAMILY_TABS = [
  { id: 'BTTS', label: 'Both Teams to Score' },
  { id: 'Goals', label: 'Goals' },
  { id: 'Double Chance', label: 'Double Chance' },
  { id: '1X2', label: 'Match Result' },
] as const;

type PickFamilyTabId = (typeof PICK_FAMILY_TABS)[number]['id'];

const EDGE_FLOORS = [0, 2, 3, 5, 8] as const;
/** Sentinel for the edge filter that keeps negative-edge sides too. */
const ALL_ASSESSED = 'all' as const;
type EdgeFilter = typeof ALL_ASSESSED | number;

const BASIS_LABELS: Record<ProbabilityBasis, string> = {
  book: 'Book %',
  model: 'Model %',
  both: 'Both',
};

const BASIS_TITLES: Record<ProbabilityBasis, string> = {
  book: 'The de-vigged bookmaker probability on the pick.',
  model: "The framework's own probability for the pick.",
  both: 'Every estimate the pick carries must clear the floor.',
};

const PICK_SORT_CHOICES: ReadonlyArray<RecordSortChoice> = [
  { key: 'default', label: 'Strongest first' },
  { key: 'kickoff', label: 'Kick-off', defaultDirection: SORT_ASC },
  { key: 'fixture', label: 'Fixture', defaultDirection: SORT_ASC },
  { key: 'pick', label: 'Pick', defaultDirection: SORT_ASC },
  { key: 'odds', label: 'Odds', defaultDirection: SORT_DESC },
  { key: 'model', label: 'Model win %', defaultDirection: SORT_DESC },
  { key: 'book', label: 'Market fair %', defaultDirection: SORT_DESC },
  { key: 'edge', label: 'Edge (pp)', defaultDirection: SORT_DESC },
  { key: 'confidence', label: 'Confidence', defaultDirection: SORT_DESC },
  { key: 'familyRoi', label: 'Market ROI', defaultDirection: SORT_DESC },
  { key: 'result', label: 'Result', defaultDirection: SORT_ASC },
];

export function ScoredPicksView({
  rows,
  familyRecords,
  filters,
  onFiltersChange,
  selectedLegs,
  onToggleMarket,
  onOpenTicket,
  onClearLegs,
  onOpenFixture,
  shortlistView,
}: ScoredPicksViewProps) {
  const [edgeFilter, setEdgeFilter] = useState<EdgeFilter>(0);
  const [search, setSearch] = useState('');
  const [mode, setMode] = useState<PickMode>('scored');
  const [visibleLimit, setVisibleLimit] = useState(LIST_PAGE_SIZE);
  const [bttsSweetspotOnly, setBttsSweetspotOnly] = useState(true);
  const [expandedGroups, setExpandedGroups] = useState<Record<string, boolean>>(
    {}
  );
  const [sort, setSort] = useState<SortState>({
    key: null,
    direction: SORT_DESC,
  });
  const [advancedOpen, setAdvancedOpen] = useState(
    () =>
      filters.marketSelections.length > 0 ||
      filters.marketFairBands.length > 0
  );
  const format = useOddsFormat();

  const updateFilters = (patch: Partial<SlateFilterState>) => {
    onFiltersChange({ ...filters, ...patch });
    setVisibleLimit(LIST_PAGE_SIZE);
  };

  useEffect(() => {
    if (filters.marketType === 'all') {
      updateFilters({ marketType: 'BTTS', marketSelections: [], marketFairBands: [] });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const selectFamily = (type: SlateFilterState['marketType']) => {
    // The family is the coarse level of the market dimension: switching it
    // drops the outcome chips it no longer shows, so a hidden chip can never
    // keep filtering behind the user's back.
    const marketSelections =
      type === 'all'
        ? filters.marketSelections
        : filters.marketSelections.filter(
            (key) =>
              MARKET_FILTERS.find((selection) => selection.key === key)
                ?.marketType === type
          );
    // Fair bands are a Goals-only chip; hide and clear them on other families.
    const marketFairBands =
      type === 'all' || type === 'Goals' ? filters.marketFairBands : [];
    updateFilters({ marketType: type, marketSelections, marketFairBands });
  };

  const toggleMarketSelection = (key: string) => {
    const marketSelections = filters.marketSelections.includes(key)
      ? filters.marketSelections.filter((item) => item !== key)
      : [...filters.marketSelections, key];
    updateFilters({ marketSelections });
  };

  const toggleMarketFairBand = (id: MarketFairBandId) => {
    const next = filters.marketFairBands.includes(id)
      ? filters.marketFairBands.filter((band) => band !== id)
      : [...filters.marketFairBands, id];
    updateFilters({
      marketFairBands: MARKET_FAIR_BANDS.map((band) => band.id).filter(
        (band) => next.includes(band)
      ),
    });
  };

  // The outcome chips drill into the selected family; with no family they
  // cover the whole book.
  const marketChipOptions = useMemo(
    () =>
      filters.marketType === 'all'
        ? MARKET_FILTERS
        : MARKET_FILTERS.filter(
            (selection) => selection.marketType === filters.marketType
          ),
    [filters.marketType]
  );

  const qualified = countQualifiedPicks(rows);
  const positiveCount = useMemo(
    () => rows.filter((row) => (row.edgePts ?? 0) > 0).length,
    [rows]
  );
  const totalOdds = calculateTotalOdds(selectedLegs);

  const selectedByFixture = useMemo(() => {
    const map = new Map<string, AccaLeg>();
    for (const leg of selectedLegs) map.set(leg.fixtureId, leg);
    return map;
  }, [selectedLegs]);

  const familyByType = useMemo(
    () => new Map(familyRecords.map((record) => [record.marketType, record])),
    [familyRecords]
  );

  const presentFamilies = useMemo(() => {
    const present = new Set(rows.map((row) => row.marketType));
    return MARKET_FAMILY_ORDER.filter((type) => present.has(type));
  }, [rows]);

  // Search and the edge floor are view-local. The shared slate filters are
  // applied on top of that same base, so facet counts and the table agree.
  const baseRows = useMemo(() => {
    const query = search.trim().toLowerCase();
    return rows.filter((row) => {
      if (filters.marketType === 'BTTS' && bttsSweetspotOnly && !isBttsSweetspotPick(row, BTTS_SWEETSPOT_RULE)) {
        return false;
      }
      // League and match state are part of the shared slate query, set from
      // any match list; Picks narrows by them too instead of ignoring them.
      if (!matchesStatusFilter(row.fixture, filters.status)) return false;
      if (
        filters.leagueIds.length > 0 &&
        !filters.leagueIds.includes(row.fixture.competition)
      ) {
        return false;
      }
      if (edgeFilter !== ALL_ASSESSED && (row.edgePts ?? 0) < edgeFilter) {
        return false;
      }
      if (!query) return true;
      return (
        row.fixture.homeTeam.toLowerCase().includes(query) ||
        row.fixture.awayTeam.toLowerCase().includes(query) ||
        row.fixture.competition.toLowerCase().includes(query) ||
        row.selectionLabel.toLowerCase().includes(query) ||
        row.family.toLowerCase().includes(query)
      );
    });
  }, [rows, edgeFilter, search, filters.status, filters.leagueIds, filters.marketType, bttsSweetspotOnly]);

  const facets = useMemo(
    () => scoredPickFacets(baseRows, filters),
    [baseRows, filters]
  );
  const filtered = useMemo(
    () => filterScoredPicks(baseRows, filters),
    [baseRows, filters]
  );

  const sortAccessors = useMemo<SortAccessors<ScoredPickRow>>(
    () => ({
      kickoff: (row) => row.kickoffTimestamp,
      fixture: (row) =>
        `${row.fixture.homeTeam} ${row.fixture.awayTeam}`,
      pick: (row) => row.selectionLabel,
      odds: (row) => row.odds,
      model: (row) => row.modelProbability,
      book: (row) => row.bookProbability,
      edge: (row) => row.edgePts,
      confidence: (row) => row.confidence,
      familyRoi: (row) => familyByType.get(row.marketType)?.roi ?? null,
      result: (row) => row.result,
    }),
    [familyByType]
  );
  const sortedFiltered = useMemo(
    () => sortRows(filtered, sort, sortAccessors),
    [filtered, sort, sortAccessors]
  );

  // Grouping is a view preference in the shared state, so the choice survives
  // navigation. Rows arrive already filtered and sorted; grouping only folds
  // consecutive markets of one match under a single header.
  const grouped = filters.pickGrouping === 'match';
  const groups = useMemo(() => {
    const map = new Map<
      string,
      { fixture: Fixture; rows: ScoredPickRow[] }
    >();
    for (const row of sortedFiltered) {
      const group = map.get(row.fixtureId);
      if (group) group.rows.push(row);
      else map.set(row.fixtureId, { fixture: row.fixture, rows: [row] });
    }
    return [...map.values()].map((group) => ({
      ...group,
      // Within a match the desk's own ranking wins over the page's column
      // sort: the preferred pick must stay on top however the list is sorted.
      rows: rankScoredPicks(group.rows),
    }));
  }, [sortedFiltered]);

  const shown = sortedFiltered.slice(0, visibleLimit);
  const shownGroups = groups.slice(0, visibleLimit);
  const totalUnits = grouped ? groups.length : sortedFiltered.length;
  const shownUnits = Math.min(visibleLimit, totalUnits);

  const update = (apply: () => void) => {
    apply();
    setVisibleLimit(LIST_PAGE_SIZE);
  };

  const blockedReason = (row: ScoredPickRow): string | null => {
    if (!isPreMatchFixture(row.fixture)) {
      return 'This match has started, so its price can no longer be placed.';
    }
    const policy = ticketPolicyFor(row.market, row.fixture);
    if (!policy.allowInTicket) return policy.reason;
    return null;
  };

  // One leg per fixture: ticking a second market of the same match replaces
  // the first. The grouped header says so, and the checkbox reflects it.
  const renderLeading = (row: ScoredPickRow) => {
    const existing = selectedByFixture.get(row.fixtureId);
    const checked = existing?.marketId === row.market.id;
    const reason = blockedReason(row);
    return (
      <label
        className={`inline-flex items-center ${
          reason ? 'cursor-not-allowed' : 'cursor-pointer'
        }`}
        title={reason ?? (checked ? 'Remove from ticket' : 'Add to ticket')}
      >
        <input
          type="checkbox"
          checked={checked}
          disabled={reason !== null}
          onChange={() => onToggleMarket(row.fixture, row.market)}
          aria-label={`${row.fixture.homeTeam} v ${row.fixture.awayTeam}: ${row.selectionLabel}`}
          className="h-4 w-4 rounded border-slate-300 accent-emerald-700 disabled:opacity-40"
        />
      </label>
    );
  };

  const emptyMessage = (
    <p className="rounded-xl border border-slate-200 bg-white px-4 py-6 text-sm text-slate-500">
      No pick matches these filters. Lower the edge or probability floor, or
      clear the market chips.
    </p>
  );

  return (
    <section aria-label="Picks to review" className="space-y-4">
      <PageHeader
        eyebrow="Picks"
        title="Picks to review"
        description="Every assessed pick on the slate: model win % against the de-vigged market fair %. Strong picks clear the model's minimum edge and probability thresholds. Tick legs to build an acca, then save the ticket to grade it later."
        meta={
          <span className="font-mono tabular-nums">
            {fmtCount(positiveCount)} positive-edge markets · {fmtCount(qualified)}{' '}
            strong picks · {fmtCount(selectedLegs.length)} in ticket
            {edgeFilter === ALL_ASSESSED
              ? ` · showing all ${fmtCount(rows.length)} assessed`
              : ''}
          </span>
        }
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <OddsFormatToggle />
            <button
              type="button"
              onClick={() =>
                updateFilters({
                  pickGrouping: grouped ? 'flat' : 'match',
                })
              }
              aria-pressed={grouped}
              className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-700"
            >
              {grouped ? 'Flat list' : 'Group by match'}
            </button>
            {shortlistView && (
              <button
                type="button"
                onClick={() =>
                  setMode(mode === 'scored' ? 'shortlist' : 'scored')
                }
                className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-700"
              >
                {mode === 'scored' ? 'Shortlist view' : 'Pick list'}
              </button>
            )}
          </div>
        }
      />

      {mode === 'shortlist' && shortlistView ? (
        shortlistView
      ) : (
        <>
          <div className="rounded-xl border border-slate-200 bg-white p-3">
            <TabNav
              items={PICK_FAMILY_TABS.map((t) => ({ id: t.id, label: t.label }))}
              activeId={PICK_FAMILY_TABS.some((t) => t.id === filters.marketType) ? (filters.marketType as PickFamilyTabId) : 'BTTS'}
              onSelect={(id) => selectFamily(id as PickFamilyTabId)}
              label="Pick market tabs"
            />
          </div>

          {filters.marketType === 'BTTS' && (() => {
            const bttsRows = rows.filter((r) => r.marketType === 'BTTS');
            const bttsYesRows = bttsRows.filter((r) => (r.selectionLabel || '').toLowerCase().includes('yes'));
            const sweetspotRows = bttsRows.filter((r) => isBttsSweetspotPick(r, BTTS_SWEETSPOT_RULE));
            const badZoneRows = bttsYesRows.filter((r) => {
              const odds = r.odds;
              const fair = r.modelProbability;
              if (fair === null) return false;
              return odds >= 1.7 || fair < 55 || (fair >= 50 && fair < 60 && odds >= 1.5 && odds <= 1.8);
            });
            return (
            <div className="rounded-xl border border-emerald-200 bg-emerald-50/40 p-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <p className="text-xs font-semibold uppercase tracking-wide text-emerald-800">BTTS sweetspot (dynamic rule)</p>
                  <p className="mt-1 text-sm text-slate-700">
                    Active rule: <span className="font-medium">{bttsSweetspotRuleLabel(BTTS_SWEETSPOT_RULE)}</span>
                  </p>
                </div>
                <label className="inline-flex items-center gap-2 text-sm text-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={bttsSweetspotOnly}
                    onChange={(e) => {
                      setBttsSweetspotOnly(e.target.checked);
                      setVisibleLimit(LIST_PAGE_SIZE);
                    }}
                    className="accent-emerald-700"
                  />
                  <span className="font-semibold">Sweetspot only</span>
                </label>
              </div>

              <div className="mt-3 grid gap-3 sm:grid-cols-3">
                <div className="rounded-lg border border-slate-200 bg-white p-3">
                  <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">BTTS picks (current slate)</p>
                  <p className="mt-1 text-lg font-bold text-slate-900">{fmtCount(bttsRows.length)}</p>
                  <p className="text-xs text-slate-500">{fmtCount(bttsYesRows.length)} BTTS Yes</p>
                </div>
                <div className="rounded-lg border border-emerald-200 bg-white p-3">
                  <p className="text-xs font-semibold uppercase tracking-wide text-emerald-700">Sweetspot matches</p>
                  <p className="mt-1 text-lg font-bold text-emerald-800">{fmtCount(sweetspotRows.length)}</p>
                  <p className="text-xs text-slate-500">Currently qualifying by rule</p>
                </div>
                <div className="rounded-lg border border-amber-200 bg-white p-3">
                  <p className="text-xs font-semibold uppercase tracking-wide text-amber-700">Bad-zone BTTS Yes</p>
                  <p className="mt-1 text-lg font-bold text-amber-800">{fmtCount(badZoneRows.length)}</p>
                  <p className="text-xs text-slate-500">Odds/fair zones to avoid</p>
                </div>
              </div>

              <div className="mt-3 rounded-lg border border-slate-200 bg-white p-3 text-sm text-slate-700">
                <p className="font-semibold text-slate-800">Rule (system-configured)</p>
                <ul className="mt-2 list-disc space-y-1 pl-5">
                  <li>Gate: <span className="font-mono">modelProbability * odds - 1 &gt; 0</span> (positive derived edge required).</li>
                  <li>BTTS Yes entry: fair ≥ {BTTS_SWEETSPOT_RULE.minFairPercent}% and decimal odds {BTTS_SWEETSPOT_RULE.minOdds.toFixed(2)}–{BTTS_SWEETSPOT_RULE.maxOdds.toFixed(2)}.</li>
                  <li>Bad zones flagged: odds ≥ 1.70, fair &lt; 55%, or fair 50–59% with odds 1.50–1.80.</li>
                  <li>Counts above update automatically from the current slate/filters data.</li>
                </ul>
              </div>
            </div>
            );
          })()}

          {/* Family chips double as the study: each one carries the settled
              hit rate and ROI the model actually earned in that family. */}
          <div className="rounded-xl border border-slate-200 bg-white p-3">
            <div
              role="group"
              aria-label="Filter by market"
              className="flex flex-wrap items-center gap-2"
            >
              <button
                type="button"
                aria-pressed={filters.marketType === 'all'}
                onClick={() => selectFamily('all')}
                className={`rounded-full border px-3 py-1.5 text-left text-xs transition-colors cursor-pointer ${
                  filters.marketType === 'all'
                    ? 'border-emerald-300 bg-emerald-50 text-emerald-900'
                    : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
                }`}
              >
                <span className="block font-semibold">All markets</span>
                <span className="block font-mono tabular-nums text-slate-500">
                  {fmtCount(positiveCount)} positive edge
                </span>
              </button>
              {presentFamilies.map((type) => {
                const record = familyByType.get(type);
                const active = filters.marketType === type;
                return (
                  <button
                    key={type}
                    type="button"
                    aria-pressed={active}
                    onClick={() => selectFamily(type)}
                    className={`rounded-full border px-3 py-1.5 text-left text-xs transition-colors cursor-pointer ${
                      active
                        ? 'border-emerald-300 bg-emerald-50 text-emerald-900'
                        : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
                    }`}
                  >
                    <span className="block font-semibold">
                      {marketFamilyLabel(type)}
                    </span>
                    <span className="block font-mono tabular-nums text-slate-500">
                      {record
                        ? `${fmtPercent(record.hitRate, 1)} · ${fmtFixed(record.roi, 1, {
                            sign: true,
                            suffix: '%',
                          })} roi`
                        : 'No settled record'}
                    </span>
                  </button>
                );
              })}

              <div className="ml-auto flex flex-wrap items-center gap-2">
                <label className="relative min-w-[11rem]">
                  <span className="sr-only">Search picks</span>
                  <Search
                    className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400"
                    aria-hidden="true"
                  />
                  <input
                    type="search"
                    value={search}
                    onChange={(event) =>
                      update(() => setSearch(event.target.value))
                    }
                    placeholder="Team, market or league"
                    className="h-9 w-full rounded-lg border border-slate-200 bg-white pl-8 pr-3 text-sm text-slate-800 placeholder:text-slate-400 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-700"
                  />
                </label>
                <label className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-600">
                  <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
                  <span className="sr-only">Minimum edge</span>
                  <select
                    value={String(edgeFilter)}
                    onChange={(event) =>
                      update(() =>
                        setEdgeFilter(
                          event.target.value === ALL_ASSESSED
                            ? ALL_ASSESSED
                            : Number(event.target.value)
                        )
                      )
                    }
                    className="h-9 rounded-lg border border-slate-200 bg-white px-2 text-sm font-normal text-slate-700 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-700"
                  >
                    {EDGE_FLOORS.map((floor) => (
                      <option key={floor} value={floor}>
                        {floor === 0 ? 'Any edge' : `Edge ≥ ${floor} pts`}
                      </option>
                    ))}
                    <option value={ALL_ASSESSED}>All assessed</option>
                  </select>
                </label>
              </div>
            </div>

            {/* The probability floor and the market chips write the same
                slate filter state the card board reads, so a view set on one
                page survives a switch to the other. */}
            <div className="mt-3 border-t border-slate-100 pt-3">
              <div className="flex flex-wrap items-end gap-x-4 gap-y-2">
                <FilterChipGroup
                  label="Win probability"
                  ariaLabel="Filter picks by win probability"
                  options={PROBABILITY_THRESHOLDS.map((threshold) => ({
                    id: String(threshold),
                    label: threshold === 0 ? 'Any' : `≥${threshold}%`,
                    count: facets.probabilities[threshold],
                  }))}
                  value={String(filters.minProbability)}
                  onChange={(value) =>
                    updateFilters({ minProbability: Number(value) })
                  }
                />
                <div className="mb-0.5 min-w-0">
                  <p className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-slate-500">
                    Floor reads
                  </p>
                  <div
                    role="group"
                    aria-label="Probability estimate the floor reads"
                    className="flex items-center gap-1 rounded-lg bg-slate-100 p-1"
                  >
                    {PROBABILITY_BASES.map((basis) => (
                      <button
                        key={basis}
                        type="button"
                        aria-pressed={filters.probabilityBasis === basis}
                        title={BASIS_TITLES[basis]}
                        onClick={() =>
                          updateFilters({ probabilityBasis: basis })
                        }
                        className={`whitespace-nowrap rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors cursor-pointer ${
                          filters.probabilityBasis === basis
                            ? 'bg-white text-slate-900 shadow-xs'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        {BASIS_LABELS[basis]}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
              <p className="mt-1 text-xs leading-snug text-slate-500">
                {filters.probabilityBasis === 'both'
                  ? 'Both: the model and the de-vigged book must each clear the floor.'
                  : filters.probabilityBasis === 'book'
                    ? 'Book: the de-vigged bookmaker probability must clear the floor.'
                    : "Model: the framework's own probability must clear the floor."}
              </p>

              {/* Odds band chips: All, ≥1.20, ≥1.30, ≥1.40, ≥1.50, ≥1.60, ≥1.70, ≥1.80, ≥1.90, ≥2.00 */}
              <FilterChipGroup
                label="Min odds"
                ariaLabel="Filter picks by minimum decimal odds"
                options={ODDS_BAND_CHIPS.map((band) => ({
                  id: band.id,
                  label: band.label,
                  count: 0,
                }))}
                value={filters.minOddsInput ? String(filters.minOddsInput) : 'all'}
                onChange={(value: string) => {
                  if (value === 'all') {
                    updateFilters({ minOddsInput: '' });
                  } else {
                    updateFilters({ minOddsInput: value });
                  }
                }}
              />
              <AdvancedFilters
                id="picks-advanced-filters"
                open={advancedOpen}
                onToggle={() => setAdvancedOpen((open) => !open)}
                activeCount={
                  (filters.marketSelections.length > 0 ? 1 : 0) +
                  (filters.marketFairBands.length > 0 ? 1 : 0)
                }
              >
                <div className="min-w-0">
                  <div className="mb-1.5 flex items-center justify-between gap-2">
                    <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                      {filters.marketType === 'all'
                        ? 'Market chips'
                        : `${marketFamilyLabel(filters.marketType)} chips`}
                    </p>
                    {(filters.marketSelections.length > 0 ||
                      filters.marketFairBands.length > 0) && (
                      <button
                        type="button"
                        onClick={() =>
                          updateFilters({
                            marketSelections: [],
                            marketFairBands: [],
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
                      onClick={() => updateFilters({ marketSelections: [] })}
                      aria-pressed={filters.marketSelections.length === 0}
                      className={`rounded border px-1.5 py-1 text-xs font-semibold transition-colors cursor-pointer ${
                        filters.marketSelections.length === 0
                          ? 'border-slate-900 bg-slate-900 text-white'
                          : 'border-slate-200 bg-white text-slate-600 hover:border-slate-300 hover:bg-slate-50'
                      }`}
                    >
                      All{' '}
                      <span className="font-mono tabular-nums opacity-70">
                        {facets.selectionsTotal}
                      </span>
                    </button>
                    {marketChipOptions.map((selection) => {
                      const active = filters.marketSelections.includes(
                        selection.key
                      );
                      return (
                        <button
                          key={selection.key}
                          type="button"
                          onClick={() => toggleMarketSelection(selection.key)}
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
                            {facets.selections[selection.key] ?? 0}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                  {(filters.marketType === 'all' ||
                    filters.marketType === 'Goals') && (
                    <div className="mt-3 border-t border-slate-100 pt-3">
                      <div className="mb-1.5 flex items-center justify-between gap-2">
                        <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                          Goals market fair % band
                        </p>
                        {filters.marketFairBands.length > 0 && (
                          <button
                            type="button"
                            onClick={() =>
                              updateFilters({ marketFairBands: [] })
                            }
                            className="text-xs font-semibold text-emerald-800 underline underline-offset-2 hover:text-emerald-900 cursor-pointer"
                          >
                            Any band
                          </button>
                        )}
                      </div>
                      <div
                        role="group"
                        aria-label="Filter Goals picks by market fair probability band"
                        className="flex flex-wrap items-center gap-1"
                      >
                        <button
                          type="button"
                          onClick={() =>
                            updateFilters({ marketFairBands: [] })
                          }
                          aria-pressed={filters.marketFairBands.length === 0}
                          className={`rounded border px-1.5 py-1 text-xs font-semibold transition-colors cursor-pointer ${
                            filters.marketFairBands.length === 0
                              ? 'border-slate-900 bg-slate-900 text-white'
                              : 'border-slate-200 bg-white text-slate-600 hover:border-slate-300 hover:bg-slate-50'
                          }`}
                        >
                          Any{' '}
                          <span className="font-mono tabular-nums opacity-70">
                            {facets.fairBandsTotal}
                          </span>
                        </button>
                        {MARKET_FAIR_BANDS.map((band) => {
                          const active = filters.marketFairBands.includes(
                            band.id
                          );
                          return (
                            <button
                              key={band.id}
                              type="button"
                              onClick={() => toggleMarketFairBand(band.id)}
                              aria-pressed={active}
                              className={`inline-flex items-center gap-1 rounded border px-1.5 py-1 text-xs font-medium transition-colors cursor-pointer ${
                                active
                                  ? 'border-emerald-700 bg-emerald-700 text-white'
                                  : 'border-slate-200 bg-white text-slate-600 hover:border-slate-300 hover:bg-slate-50'
                              }`}
                            >
                              <span>{band.label}</span>
                              <span className="font-mono tabular-nums opacity-70">
                                {facets.fairBands[band.id] ?? 0}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                      <p className="mt-1 text-xs leading-snug text-slate-500">
                        De-vigged Market fair %. Narrows Goals picks only;
                        other families stay.
                      </p>
                    </div>
                  )}
                </div>
              </AdvancedFilters>
            </div>
          </div>

          <div className="mb-2 flex justify-end px-1">
            <RecordSortControl
              value={sort.key ?? 'default'}
              direction={sort.direction}
              choices={PICK_SORT_CHOICES}
              onChange={(key, direction) =>
                setSort({
                  key: key === 'default' ? null : key,
                  direction,
                })
              }
            />
          </div>
          {grouped ? (
            groups.length === 0 ? (
              emptyMessage
            ) : (
              <div className="space-y-3">
                {shownGroups.map(({ fixture, rows: groupRows }) => {
                  const head = groupRows[0];
                  const selected = selectedByFixture.get(fixture.id);
                  const selectedRow = selected
                    ? groupRows.find(
                        (row) => row.market.id === selected.marketId
                      )
                    : undefined;
                  const preferred = groupRows[0];
                  // Single-market groups need no second click to be useful.
                  const expanded =
                    expandedGroups[fixture.id] ?? groupRows.length === 1;
                  return (
                    <section
                      key={fixture.id}
                      aria-label={`${fixture.homeTeam} v ${fixture.awayTeam}`}
                      className="overflow-hidden rounded-xl border border-slate-200 bg-white"
                    >
                      <header className="flex flex-wrap items-start justify-between gap-x-3 gap-y-2 border-b border-slate-200 bg-slate-50/70 px-3.5 py-2.5">
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-500">
                            <span className="whitespace-nowrap font-mono tabular-nums text-slate-600">
                              {kickoffLabel(head.kickoffTime, 'CAT')}
                            </span>
                            <span aria-hidden="true">·</span>
                            <span>{fixture.competition}</span>
                            {head.score && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span className="whitespace-nowrap font-mono tabular-nums text-slate-700">
                                  {head.score}
                                </span>
                              </>
                            )}
                            <span aria-hidden="true">·</span>
                            <span>{head.state}</span>
                          </div>
                          {onOpenFixture ? (
                            <button
                              type="button"
                              onClick={() => onOpenFixture(fixture)}
                              className="mt-0.5 block break-words text-left text-sm font-semibold text-slate-900 underline-offset-2 hover:text-emerald-800 hover:underline cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-700"
                            >
                              {fixture.homeTeam} v {fixture.awayTeam}
                            </button>
                          ) : (
                            <p className="mt-0.5 break-words text-sm font-semibold text-slate-900">
                              {fixture.homeTeam} v {fixture.awayTeam}
                            </p>
                          )}
                          <p className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-500">
                            <span>
                              {fmtCount(groupRows.length)}{' '}
                              {groupRows.length === 1 ? 'market' : 'markets'}
                            </span>
                            <span aria-hidden="true">·</span>
                            <span>
                              <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[11px] font-semibold text-emerald-900">
                                {preferred.selectionLabel}
                              </span>
                              {preferred.edgePts === null
                                ? ''
                                : ` (${fmtFixed(preferred.edgePts, 1, {
                                    sign: true,
                                  })})`}
                            </span>
                            <span aria-hidden="true">·</span>
                            <span>1 leg per match</span>
                            {selectedRow && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span className="font-medium text-emerald-800">
                                  in ticket: {selectedRow.selectionLabel}
                                </span>
                              </>
                            )}
                          </p>
                        </div>
                        <div className="flex shrink-0 flex-wrap items-center gap-2">
                          <button
                            type="button"
                            aria-expanded={expanded}
                            onClick={() =>
                              setExpandedGroups((previous) => ({
                                ...previous,
                                [fixture.id]: !expanded,
                              }))
                            }
                            className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-700"
                          >
                            {expanded ? (
                              <ChevronDown
                                className="h-3.5 w-3.5"
                                aria-hidden="true"
                              />
                            ) : (
                              <ChevronRight
                                className="h-3.5 w-3.5"
                                aria-hidden="true"
                              />
                            )}
                            {expanded
                              ? 'Hide markets'
                              : `Show ${groupRows.length}`}
                          </button>
                          {onOpenFixture && (
                            <button
                              type="button"
                              onClick={() => onOpenFixture(fixture)}
                              className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-700"
                            >
                              Open match
                            </button>
                          )}
                        </div>
                      </header>
                      {expanded && (
                        <ScoredPickList
                          rows={groupRows}
                          kickoffZone="CAT"
                          ariaLabel={`Markets for ${fixture.homeTeam} v ${fixture.awayTeam}`}
                          showFixtureHeader={false}
                          plainList
                          showConfidence
                          familyByType={familyByType}
                          onOpenFixture={onOpenFixture}
                          renderLeading={renderLeading}
                        />
                      )}
                    </section>
                  );
                })}
              </div>
            )
          ) : (
            <ScoredPickList
              rows={shown}
              kickoffZone="CAT"
              ariaLabel="Picks to review: every assessed priced selection with its model win %, market fair % and edge"
              showConfidence
              familyByType={familyByType}
              onOpenFixture={onOpenFixture}
              renderLeading={renderLeading}
              empty={emptyMessage}
            />
          )}
          <p className="flex flex-wrap items-center gap-1 text-xs leading-relaxed text-slate-600">
            Archived odds at snapshot capture. Prices are not live and may have
            changed.
            <InfoHint infoKey="archivedOdds" />
          </p>

          <ShowMoreFooter
            shown={shownUnits}
            total={totalUnits}
            noun={grouped ? 'matches' : 'picks'}
            onShowMore={() =>
              setVisibleLimit((current) => current + LIST_PAGE_SIZE)
            }
            onShowAll={() => setVisibleLimit(totalUnits)}
          />

          {selectedLegs.length > 0 && (
            <div className="sticky bottom-3 z-20 mt-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-emerald-200 bg-white/95 px-4 py-3 shadow-lg backdrop-blur">
              <div className="flex flex-wrap items-center gap-2.5 text-sm">
                <span className="rounded-full bg-emerald-700 px-2 py-0.5 text-xs font-bold text-white">
                  {selectedLegs.length}
                </span>
                <span className="font-semibold text-slate-800">
                  {selectedLegs.length === 1 ? 'leg' : 'legs'} selected
                </span>
                <span className="text-slate-300" aria-hidden="true">
                  ·
                </span>
                <span className="font-mono tabular-nums text-slate-700">
                  @{formatOddsValue(totalOdds, format)}
                </span>
              </div>
              <div className="flex items-center gap-2">
                {onClearLegs && (
                  <button
                    type="button"
                    onClick={onClearLegs}
                    className="rounded-lg px-3 py-1.5 text-sm font-semibold text-slate-600 hover:bg-slate-100 cursor-pointer"
                  >
                    Clear
                  </button>
                )}
                <button
                  type="button"
                  onClick={onOpenTicket}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-700 px-3.5 py-1.5 text-sm font-semibold text-white hover:bg-emerald-800 cursor-pointer"
                >
                  Review ticket
                  <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              </div>
            </div>
          )}
        </>
      )}
    </section>
  );
}
