import { useEffect, useMemo, useState } from 'react';
import type {
  AccaLeg,
  AccaStrategy,
  DeepAnalysisResponse,
  Fixture,
  FrameworkSlateSummary,
  MarketOption,
  PickRecordsResponse,
} from '../types/fixtures.ts';
import type { RefereeHistorySummary } from '../types/referee.ts';
import { apiFetch } from '../utils/api.ts';
import { groupRowsByDate } from '../utils/dateGroups.ts';
import {
  evaluateMarketSettlement,
  getFixtureResultLabel,
} from '../utils/accaMath.ts';
import {
  getAnalystNote,
  getAnalystNoteSource,
  gradeNoteOutcome,
  resolveCardNoteMarket,
} from '../utils/analystNote.ts';
import { evaluatePickCandidate } from '../utils/pickSelection.ts';
import { DEFAULT_FRAMEWORK_CONFIG } from '../framework/config.ts';
import {
  buildTicketImpact,
  buildValueVerdict,
  type TicketImpact,
  type ValueVerdict,
} from '../utils/valueVerdict.ts';
import {
  marketProbability,
  sortMarketsByProbability,
} from '../utils/probability.ts';
import type { SortDirection, SortState } from '../utils/tableSort.ts';
import { SORT_ASC, sortRows, toggleSort } from '../utils/tableSort.ts';
import { resolvePick } from '../utils/pickResolver.ts';
import { goalMarketParts } from '../utils/marketLadder.ts';
import { isPreMatchFixture } from '../utils/priceQuality.ts';
import {
  angleConfidence,
  buildFeaturedAngle,
} from '../utils/recommendedAngle.ts';
import {
  MARKET_FILTERS,
  bestModelEdge,
  boardMarketPool,
  boardTilePool,
  countAngleBands,
  countCoverBands,
  countMarketFairBands,
  countMarketSelections,
  countMarketTypes,
  countModelEdges,
  countNoteBands,
  countSlateFilters,
  hasMarketFilters,
  matchingMarkets,
  matchesSlateFilters,
  parseOddsInput,
  toSlateFilters,
} from '../utils/slateFilters.ts';
import {
  DEFAULT_SLATE_FILTER_STATE,
  loadSlateFilterState,
} from '../utils/slateFilterState.ts';
import type { SlateFilterState } from '../utils/slateFilterState.ts';
import {
  detectFilterPreset,
  presetFilters,
} from '../utils/slateFilterPresets.ts';
import type { SlateFilterPresetSelection } from '../utils/slateFilterPresets.ts';
import { DateGroups } from './ui/DateGroups.tsx';
import { EmptyState, InlineLoading } from './ui/States.tsx';
import { LIST_PAGE_SIZE, ShowMoreFooter } from './ui/ShowMoreFooter.tsx';
import { useMatchDetail } from './fixtures/MatchDetailProvider.tsx';
import { ActiveFilterBar } from './fixtures/ActiveFilterBar.tsx';
import { FixtureCard } from './fixtures/FixtureCard.tsx';
import { marketFairBandLabel } from '../utils/marketFairBands.ts';
import { FixtureFilters } from './fixtures/FixtureFilters.tsx';
import { PickRecordSummary } from './fixtures/PickRecordSummary.tsx';
import { SlateHeader, shouldOfferRecapture } from './fixtures/SlateHeader.tsx';
import type {
  ActiveFilterChip,
  FixtureCardModel,
} from './fixtures/fixtureShared.ts';
import {
  CONFIDENCE_FILTER_LABELS,
  marketTypeShortLabel,
} from './fixtures/fixtureShared.ts';
import { matchesStatusFilter, STATUS_FILTER_LABELS } from '../utils/fixtureStatus.ts';
import { sortFixtures } from '../utils/fixtureSort.ts';
import { competitionCounts } from '../utils/slateDesk.ts';

interface FixtureBoardProps {
  fixtures: Fixture[];
  selectedDate: string;
  todayDate: string;
  dataProvider: string;
  /** `archive` means the slate was served from disk without an API call. */
  slateSource?: 'live' | 'archive';
  /** When this matchday's prices were first captured. */
  capturedAt?: string;
  isRecapturing?: boolean;
  /** Explicitly replaces frozen prices with a fresh capture. */
  onRecapturePrices?: () => void;
  isFetchingDate: boolean;
  selectedLegs: AccaLeg[];
  strategy: AccaStrategy;
  frameworkSlate?: FrameworkSlateSummary;
  /** Card history per referee name, shipped with the slate. */
  refereeSummaries?: Record<string, RefereeHistorySummary>;
  onToggleMarket: (fixture: Fixture, market: MarketOption) => void;
  deepAnalyses: Record<string, DeepAnalysisResponse>;
  analyzingIds: Record<string, boolean>;
  analysisErrors: Record<string, string>;
  onRequestDeepAnalysis: (fixture: Fixture) => void;
  /** Optional controlled slate filters. When supplied, App owns the value. */
  filters?: SlateFilterState;
  onFiltersChange?: (next: SlateFilterState) => void;
  /** Optional controlled preset, deep-linked from the URL by App. */
  activePreset?: SlateFilterPresetSelection;
  onPresetChange?: (id: SlateFilterPresetSelection) => void;
}

export function FixtureBoard({
  fixtures,
  selectedDate,
  todayDate,
  dataProvider,
  slateSource,
  capturedAt,
  isRecapturing = false,
  onRecapturePrices,
  isFetchingDate,
  selectedLegs,
  strategy,
  frameworkSlate,
  refereeSummaries,
  onToggleMarket,
  deepAnalyses,
  analyzingIds,
  analysisErrors,
  onRequestDeepAnalysis,
  filters: controlledFilters,
  onFiltersChange,
  activePreset: controlledPreset,
  onPresetChange,
}: FixtureBoardProps) {
  // One object so the chips, the saved copy and the storage write agree.
  // App may own this value to sync filters to the signed-in user's account.
  const [internalFilters, setInternalFilters] = useState<SlateFilterState>(
    loadSlateFilterState
  );
  const [internalPreset, setInternalPreset] = useState<SlateFilterPresetSelection>(
    () => detectFilterPreset(loadSlateFilterState())
  );
  const filters = controlledFilters ?? internalFilters;
  const activePreset = controlledPreset ?? internalPreset;
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});
  const [visibleLimit, setVisibleLimit] = useState<number>(LIST_PAGE_SIZE);
  // The brief reads as a ladder: lines ascending, Over before Under. The
  // probability-first order stays available from the column headers.
  const [marketSort, setMarketSort] = useState<SortState>({
    key: 'line',
    direction: SORT_ASC,
  });
  const [pickRecords, setPickRecords] = useState<PickRecordsResponse | null>(null);
  const { openFixture } = useMatchDetail();

  useEffect(() => {
    let cancelled = false;
    apiFetch<PickRecordsResponse>('/api/fixtures/pick-records', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ strategy }),
    })
      .then((data) => {
        if (!cancelled) setPickRecords(data);
      })
      .catch(() => {
        // The board works without history; never block fixtures on a stat.
        if (!cancelled) setPickRecords(null);
      });
    return () => {
      cancelled = true;
    };
  }, [strategy]);

  const handlePresetChange = (id: SlateFilterPresetSelection) => {
    if (onPresetChange) {
      onPresetChange(id);
      return;
    }
    setInternalPreset(id);
    if (id !== 'custom') {
      setInternalFilters((current) => presetFilters(id, current));
    }
  };

  const updateFilters = (patch: Partial<SlateFilterState>) => {
    const next = { ...filters, ...patch };
    if (onFiltersChange) {
      onFiltersChange(next);
    } else {
      setInternalFilters(next);
      setInternalPreset(detectFilterPreset(next));
    }
  };

  const resetSlateFilters = () => {
    // Sort is a view preference, not a filter: clearing filters keeps it.
    const next: SlateFilterState = {
      ...DEFAULT_SLATE_FILTER_STATE,
      sortKey: filters.sortKey,
      sortDirection: filters.sortDirection,
    };
    if (onFiltersChange) onFiltersChange(next);
    else setInternalFilters(next);
    if (onPresetChange) onPresetChange('default');
    else setInternalPreset('default');
  };

  const toggleSelection = (key: string) => {
    const next = marketSelections.includes(key)
      ? marketSelections.filter((item) => item !== key)
      : [...marketSelections, key];
    // A legacy type chip (from a shared link or saved preferences) must not
    // contradict the outcome the user just picked.
    updateFilters({ marketSelections: next, marketType: 'all' });
  };

  const {
    angle: angleFilter,
    cover: coverFilter,
    note: noteFilter,
    marketType,
    marketSelections,
    marketFairBands,
    leagueIds,
    search: searchQuery,
    status,
    sortKey,
    sortDirection,
    compactCards,
    minProbability,
    minModelEdge,
    kickoffWindowHours,
  } = filters;
  const minOdds = parseOddsInput(filters.minOddsInput);
  const maxOdds = parseOddsInput(filters.maxOddsInput);

  // Filters are owned and persisted by App, search included. A filter change
  // only resets this board's visible slice.
  useEffect(() => {
    setVisibleLimit(LIST_PAGE_SIZE);
  }, [selectedDate, filters]);

  // A new matchday is a fresh page: briefs and the brief's column order belong
  // to the date they were opened on, not to whatever replaces it.
  useEffect(() => {
    setExpandedIds({});
    setMarketSort({ key: 'line', direction: SORT_ASC });
  }, [selectedDate]);

  const slateFilters = useMemo(() => toSlateFilters(filters), [filters]);

  // Selecting individual outcomes narrows against the full priced ladder; the
  // default grid also shows that ladder (see `boardDisplayMarkets`).
  const marketPools = useMemo(() => {
    const map = new Map<string, MarketOption[]>();
    for (const fixture of fixtures) {
      map.set(fixture.id, boardMarketPool(fixture, slateFilters));
    }
    return map;
  }, [fixtures, slateFilters]);

  // One angle per fixture, shared by the filters, the facet counts and the
  // cards so the screen cannot rank the same match two different ways. The
  // featured admission (high fair, short price, no tail) lives in the builder.
  const anglesByFixture = useMemo(() => {
    const map = new Map<string, ReturnType<typeof buildFeaturedAngle>>();
    for (const fixture of fixtures) {
      map.set(
        fixture.id,
        buildFeaturedAngle(fixture, strategy, marketPools.get(fixture.id))
      );
    }
    return map;
  }, [fixtures, strategy, marketPools]);

  const angleFor = (fixture: Fixture) => anglesByFixture.get(fixture.id) ?? null;

  // The note filter and the note card share one resolution. A fresh on-demand
  // brief can override the stored advice, so it is part of the cache key.
  const notesByFixture = useMemo(() => {
    const map = new Map<
      string,
      { text: string | null; market: MarketOption | null; gradeable: string | null }
    >();
    for (const fixture of fixtures) {
      const fresh = deepAnalyses[fixture.id]?.bestAngle;
      const text = getAnalystNote(fixture, fresh);
      // A derived read is research prose, not a bet. Only provider advice (or
      // a fresh on-demand angle) may attach a settleable market.
      const source = getAnalystNoteSource(fixture, fresh);
      const settleable = text && source !== 'derived' ? text : null;
      map.set(fixture.id, {
        text,
        // Banded from the note's own words: a fresh note must never inherit
        // the market captured with the stored model advice.
        market: settleable ? resolveCardNoteMarket(fixture, settleable) : null,
        gradeable: settleable,
      });
    }
    return map;
  }, [fixtures, deepAnalyses]);

  const noteMarketFor = (fixture: Fixture): MarketOption | null =>
    notesByFixture.get(fixture.id)?.market ?? null;

  // One verdict per fixture, built from the Pick Guide's own candidate so the
  // card cannot recommend a price the ticket builder would refuse.
  const valueVerdictsByFixture = useMemo(() => {
    const map = new Map<string, ValueVerdict>();
    for (const fixture of fixtures) {
      const angle = anglesByFixture.get(fixture.id) ?? null;
      const candidate = evaluatePickCandidate(
        fixture,
        strategy,
        marketPools.get(fixture.id)
      );
      map.set(
        fixture.id,
        buildValueVerdict(fixture, angle?.market ?? null, candidate)
      );
    }
    return map;
  }, [fixtures, strategy, marketPools, anglesByFixture]);

  // Combined EV and dependence review for the ticket this card would join.
  const ticketImpactsByFixture = useMemo(() => {
    const map = new Map<string, TicketImpact | null>();
    for (const fixture of fixtures) {
      const angle = anglesByFixture.get(fixture.id) ?? null;
      map.set(
        fixture.id,
        buildTicketImpact(fixture, angle?.market ?? null, selectedLegs)
      );
    }
    return map;
  }, [fixtures, anglesByFixture, selectedLegs]);

  const marketChipsActive = hasMarketFilters(slateFilters);

  const hasSlateFilters =
    countSlateFilters(slateFilters) > 0 ||
    leagueIds.length > 0 ||
    status !== 'all';

  // What the sticky summary bar renders, one removable chip per active filter.
  const activeFilterChips: ActiveFilterChip[] = [];
  if (searchQuery.trim()) {
    activeFilterChips.push({
      key: 'search',
      label: `Search: ${searchQuery.trim()}`,
      clear: () => updateFilters({ search: '' }),
    });
  }
  if (leagueIds.length > 0) {
    activeFilterChips.push({
      key: 'competition',
      label:
        leagueIds.length === 1
          ? `League: ${leagueIds[0]}`
          : `Leagues: ${leagueIds.length}`,
      clear: () => updateFilters({ leagueIds: [] }),
    });
  }
  if (status !== 'all') {
    activeFilterChips.push({
      key: 'status',
      label: `Status: ${STATUS_FILTER_LABELS[status]}`,
      clear: () => updateFilters({ status: 'all' }),
    });
  }
  if (angleFilter !== 'all') {
    activeFilterChips.push({
      key: 'angle',
      label: `Angle: ${CONFIDENCE_FILTER_LABELS[angleFilter]}`,
      clear: () => updateFilters({ angle: 'all' }),
    });
  }
  if (coverFilter !== 'all') {
    activeFilterChips.push({
      key: 'cover',
      label: `Cover: ${CONFIDENCE_FILTER_LABELS[coverFilter]}`,
      clear: () => updateFilters({ cover: 'all' }),
    });
  }
  if (noteFilter !== 'all') {
    activeFilterChips.push({
      key: 'note',
      label: `Note: ${CONFIDENCE_FILTER_LABELS[noteFilter]}`,
      clear: () => updateFilters({ note: 'all' }),
    });
  }
  if (marketType !== 'all') {
    activeFilterChips.push({
      key: 'market',
      label: `Market: ${marketTypeShortLabel(marketType)}`,
      clear: () => updateFilters({ marketType: 'all' }),
    });
  }
  if (marketSelections.length > 0) {
    activeFilterChips.push({
      key: 'selections',
      label: `Markets: ${marketSelections
        .map(
          (key) =>
            MARKET_FILTERS.find((selection) => selection.key === key)
              ?.shortLabel ?? key
        )
        .join(', ')}`,
      clear: () => updateFilters({ marketSelections: [], marketType: 'all' }),
    });
  }
  if (marketFairBands.length > 0) {
    activeFilterChips.push({
      key: 'fairBands',
      label: `Goals fair: ${marketFairBands
        .map(marketFairBandLabel)
        .join(', ')}`,
      clear: () => updateFilters({ marketFairBands: [] }),
    });
  }
  if (minProbability > 0) {
    activeFilterChips.push({
      key: 'probability',
      label: `Win ≥${minProbability}%`,
      clear: () => updateFilters({ minProbability: 0 }),
    });
  }
  if (minOdds > 0 || maxOdds > 0) {
    const band =
      minOdds > 0 && maxOdds > 0
        ? `Odds ${minOdds}–${maxOdds}`
        : minOdds > 0
        ? `Odds ≥${minOdds}`
        : `Odds ≤${maxOdds}`;
    activeFilterChips.push({
      key: 'odds',
      label: band,
      clear: () => updateFilters({ minOddsInput: '', maxOddsInput: '' }),
    });
  }
  if (minModelEdge > 0) {
    activeFilterChips.push({
      key: 'edge',
      label: `Model ≥${minModelEdge} pts`,
      clear: () => updateFilters({ minModelEdge: 0 }),
    });
  }
  if (kickoffWindowHours > 0) {
    activeFilterChips.push({
      key: 'kickoff',
      label: `Next ${kickoffWindowHours}h`,
      clear: () => updateFilters({ kickoffWindowHours: 0 }),
    });
  }

  const resetAllFilters = () => {
    resetSlateFilters();
  };

  const counts = useMemo(() => {
    let withOdds = 0;
    let upcoming = 0;
    let played = 0;
    let voided = 0;
    for (const fixture of fixtures) {
      if (fixture.hasLiveOdds) withOdds++;
      if (fixture.status === 'Scheduled' && !fixture.awaitingResult) upcoming++;
      else if (fixture.status === 'Void') voided++;
      else if (fixture.status === 'Live' || fixture.status === 'Finished') played++;
    }
    return { total: fixtures.length, withOdds, upcoming, played, voided };
  }, [fixtures]);

  const competitions = useMemo(() => competitionCounts(fixtures), [fixtures]);

  // Search, status and competition narrow the pool before the slate filters,
  // so the facet counts describe what the chips would actually show.
  const baseFixtures = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    return fixtures.filter((fixture) => {
      if (!matchesStatusFilter(fixture, status)) return false;
      if (leagueIds.length > 0 && !leagueIds.includes(fixture.competition)) {
        return false;
      }
      if (!query) return true;
      return (
        fixture.homeTeam.toLowerCase().includes(query) ||
        fixture.awayTeam.toLowerCase().includes(query) ||
        fixture.competition.toLowerCase().includes(query) ||
        fixture.country.toLowerCase().includes(query) ||
        (fixture.venue ?? '').toLowerCase().includes(query)
      );
    });
  }, [fixtures, searchQuery, leagueIds, status]);

  const facetCounts = useMemo(
    () => ({
      angles: countAngleBands(baseFixtures, angleFor),
      covers: countCoverBands(baseFixtures, angleFor),
      notes: countNoteBands(baseFixtures, noteMarketFor),
      marketTypes: countMarketTypes(baseFixtures),
      selections: countMarketSelections(baseFixtures),
      fairBands: countMarketFairBands(baseFixtures),
      modelEdges: countModelEdges(baseFixtures),
    }),
    // `angleFor` and `noteMarketFor` close over these caches.
    [baseFixtures, anglesByFixture, notesByFixture]
  );

  const filteredFixtures = useMemo(() => {
    const matching = baseFixtures.filter((fixture) =>
      matchesSlateFilters(
        fixture,
        slateFilters,
        angleFor(fixture),
        Date.now(),
        noteMarketFor(fixture)
      )
    );

    return sortFixtures(matching, { key: sortKey, direction: sortDirection });
    // These helpers close over the per-fixture caches.
  }, [
    baseFixtures,
    slateFilters,
    anglesByFixture,
    notesByFixture,
    sortKey,
    sortDirection,
  ]);

  const selectedByFixture = useMemo(() => {
    const map = new Map<string, AccaLeg>();
    for (const leg of selectedLegs) {
      map.set(leg.fixtureId, leg);
    }
    return map;
  }, [selectedLegs]);

  const toggleExpanded = (id: string) => {
    const willExpand = !expandedIds[id];
    setExpandedIds((previous) => ({ ...previous, [id]: !previous[id] }));
    if (!willExpand) return;

    // The brief opens directly under the angle card now, so nudge it into view
    // rather than leaving the click without visible feedback.
    requestAnimationFrame(() => {
      const panel = document.getElementById(`brief-${id}`);
      if (!panel) return;
      const top = panel.getBoundingClientRect().top;
      if (top < 0 || top > window.innerHeight - 160) {
        panel.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      }
    });
  };

  const handleMarketSort = (
    key: string,
    defaultDirection: SortDirection = SORT_ASC
  ) => {
    setMarketSort((previous) => toggleSort(previous, key, defaultDirection));
  };

  const showRecapture = shouldOfferRecapture(
    fixtures,
    slateSource,
    onRecapturePrices
  );
  const pickLabel =
    strategy === 'probability' ? 'Highest chance' : 'Recommended';
  const weeklyExposure = useMemo(
    () =>
      frameworkSlate?.caps
        ? {
            remainingUnits: frameworkSlate.caps.remainingWeeklyExposureUnits,
            maxUnits: DEFAULT_FRAMEWORK_CONFIG.maxWeeklyExposureUnits,
          }
        : null,
    [frameworkSlate]
  );

  const fixtureModels = useMemo<FixtureCardModel[]>(() => {
    return filteredFixtures.slice(0, visibleLimit).map((fixture) => {
      const isExpanded = Boolean(expandedIds[fixture.id]);
      // The tile grid follows the market chips too: a ≥70% filter hides
      // every 57% tile instead of just dropping the match.
      const displayMarkets = sortMarketsByProbability(
        matchingMarkets(fixture, slateFilters)
      );
      // Only the expanded brief renders this table.
      const tableMarkets = isExpanded
        ? sortRows<MarketOption>(matchingMarkets(fixture, slateFilters), marketSort, {
            market: (market) => market.label,
            line: (market) => {
              const parts = goalMarketParts(market);
              if (!parts) return null;
              // Over before Under on the same line; other markets sink below.
              return parts.line + (parts.side === 'U' ? 0.001 : 0);
            },
            odds: (market) => market.odds,
            fair: (market) => marketProbability(market),
            book: (market) => market.bookmaker ?? '',
            status: (market) => evaluateMarketSettlement(fixture, market),
            rationale: (market) => market.rationale,
          })
        : [];
      const deepAnalysis = deepAnalyses[fixture.id];
      const note = notesByFixture.get(fixture.id);
      const analystNote = note?.text ?? null;
      const noteMarket = noteMarketFor(fixture);
      const angle = angleFor(fixture);
      const isSettled =
        fixture.status === 'Finished' || fixture.status === 'Void';
      const homeForm = deepAnalysis?.formHome || fixture.formHome;
      const awayForm = deepAnalysis?.formAway || fixture.formAway;
      const hasScore =
        fixture.status !== 'Scheduled' &&
        fixture.status !== 'Void' &&
        fixture.score &&
        fixture.score.home !== null &&
        fixture.score.away !== null;

      return {
        fixture,
        isExpanded,
        activeLeg: selectedByFixture.get(fixture.id) ?? null,
        displayMarkets,
        marketPoolSize: boardTilePool(fixture, slateFilters.marketSelections)
          .length,
        tableMarkets,
        deepAnalysis,
        isAnalyzing: Boolean(analyzingIds[fixture.id]),
        analysisError: analysisErrors[fixture.id],
        homeForm,
        awayForm,
        hasScore: Boolean(hasScore),
        hasHalftime: Boolean(
          hasScore &&
            fixture.score?.halftimeHome !== null &&
            fixture.score?.halftimeHome !== undefined &&
            fixture.score?.halftimeAway !== null &&
            fixture.score?.halftimeAway !== undefined
        ),
        pickMarket: resolvePick(fixture, strategy, marketPools.get(fixture.id)),
        pickLabel,
        matchState: getFixtureResultLabel(fixture),
        angle,
        valueVerdict:
          valueVerdictsByFixture.get(fixture.id) ??
          buildValueVerdict(fixture, angle?.market ?? null, null),
        ticketImpact: ticketImpactsByFixture.get(fixture.id) ?? null,
        angleOutcome:
          angle && isSettled
            ? evaluateMarketSettlement(fixture, angle.market)
            : null,
        coverOutcome:
          angle?.cover && isSettled
            ? evaluateMarketSettlement(fixture, angle.cover)
            : null,
        analystNote,
        noteBand: noteMarket
          ? angleConfidence(marketProbability(noteMarket))
          : null,
        // Each line is graded from its own words, so a settled match
        // qualifies the read even when the book never priced the selection
        // it names — and a line that names no single bet stays ungraded.
        noteOutcome: gradeNoteOutcome(fixture, note?.gradeable, isSettled),
        modelAdviceOutcome: gradeNoteOutcome(
          fixture,
          fixture.modelAdvice,
          isSettled
        ),
        weeklyExposure,
        shortestPrice: angle?.shortestPrice ?? null,
        isPreMatch: isPreMatchFixture(fixture),
        isSettled,
        modelEdge: bestModelEdge(fixture),
        showModelEdge: minModelEdge > 0,
        marketChipsActive,
        refereeSummary: fixture.referee
          ? refereeSummaries?.[fixture.referee] ?? null
          : null,
      };
    });
  }, [
    filteredFixtures,
    visibleLimit,
    expandedIds,
    slateFilters,
    marketSort,
    marketPools,
    deepAnalyses,
    analyzingIds,
    analysisErrors,
    selectedByFixture,
    anglesByFixture,
    notesByFixture,
    valueVerdictsByFixture,
    ticketImpactsByFixture,
    refereeSummaries,
    strategy,
    pickLabel,
    weeklyExposure,
    minModelEdge,
    marketChipsActive,
  ]);

  const fixtureGroups = useMemo(
    () =>
      groupRowsByDate(
        [...fixtureModels].sort((a, b) =>
          b.fixture.matchDateIso.localeCompare(a.fixture.matchDateIso)
        ),
        (model) => model.fixture.matchDateIso
      ),
    [fixtureModels]
  );

  return (
    <section aria-label="Football fixtures by date" className="space-y-4">
      <SlateHeader
        selectedDate={selectedDate}
        todayDate={todayDate}
        dataProvider={dataProvider}
        slateSource={slateSource}
        capturedAt={capturedAt}
        isFetchingDate={isFetchingDate}
        isRecapturing={isRecapturing}
        onRecapturePrices={onRecapturePrices}
        showRecapture={showRecapture}
        resultCount={filteredFixtures.length}
        totalCount={fixtures.length}
      />

      {pickRecords && pickRecords.sampleFixtures > 0 && (
        <PickRecordSummary {...pickRecords} />
      )}

      <div className="flex justify-end">
        <button
          type="button"
          onClick={() => updateFilters({ compactCards: !compactCards })}
          aria-pressed={compactCards}
          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-600 hover:bg-slate-50 hover:text-slate-900 cursor-pointer"
        >
          {compactCards ? 'Comfortable cards' : 'Compact cards'}
        </button>
      </div>

      <FixtureFilters
        filters={filters}
        activePreset={activePreset}
        onPresetChange={handlePresetChange}
        onUpdateFilters={updateFilters}
        onResetSlateFilters={resetSlateFilters}
        hasSlateFilters={hasSlateFilters}
        searchQuery={searchQuery}
        onSearchChange={(value) => updateFilters({ search: value })}
        leagueIds={leagueIds}
        onToggleLeague={(name) =>
          updateFilters({
            leagueIds: leagueIds.includes(name)
              ? leagueIds.filter((item) => item !== name)
              : [...leagueIds, name],
          })
        }
        onClearLeagues={() => updateFilters({ leagueIds: [] })}
        status={status}
        onStatusChange={(value) => updateFilters({ status: value })}
        sortKey={sortKey}
        sortDirection={sortDirection}
        onSortChange={(key, direction) =>
          updateFilters({ sortKey: key, sortDirection: direction })
        }
        counts={counts}
        baseCount={baseFixtures.length}
        competitions={competitions}
        facetCounts={facetCounts}
        minOdds={minOdds}
        maxOdds={maxOdds}
        onToggleSelection={toggleSelection}
      />

      <ActiveFilterBar chips={activeFilterChips} onReset={resetAllFilters} />

      <div id="slate-results" className="scroll-mt-24 space-y-3">
        {isFetchingDate && (
          <InlineLoading
            label={`Loading matches and live bookmaker odds for ${selectedDate}…`}
          />
        )}

        {fixtureModels.length === 0 ? (
          <EmptyState
            title="No fixtures match your current filters"
            description="Clear or loosen the filters to see more fixtures."
            action={
              <button
                type="button"
                onClick={resetAllFilters}
                className="rounded-lg bg-emerald-700 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-800 cursor-pointer"
              >
                Reset filters
              </button>
            }
          />
        ) : (
          <>
            <DateGroups
              groups={fixtureGroups}
              todayDate={todayDate}
              focusDate={selectedDate}
              idPrefix="slate-fixtures"
              renderDay={(models) => (
                <div className="space-y-3 p-4 sm:p-5">
                  {models.map((model) => (
                    <FixtureCard
                      key={model.fixture.id}
                      model={model}
                      compact={compactCards}
                      pickLabel={pickLabel}
                      marketChipsActive={marketChipsActive}
                      marketSort={marketSort}
                      onMarketSort={handleMarketSort}
                      onOpenFixture={openFixture ?? undefined}
                      onToggleExpanded={() => toggleExpanded(model.fixture.id)}
                      onToggleMarket={(market) =>
                        onToggleMarket(model.fixture, market)
                      }
                      onRequestDeepAnalysis={() =>
                        onRequestDeepAnalysis(model.fixture)
                      }
                    />
                  ))}
                </div>
              )}
            />

            <ShowMoreFooter
              shown={Math.min(visibleLimit, filteredFixtures.length)}
              total={filteredFixtures.length}
              noun="matches"
              onShowMore={() =>
                setVisibleLimit((previous) => previous + LIST_PAGE_SIZE)
              }
              onShowAll={() => setVisibleLimit(filteredFixtures.length)}
            />
          </>
        )}
      </div>
    </section>
  );
}
