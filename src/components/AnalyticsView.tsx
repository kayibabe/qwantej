import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  AnalyticsRefreshResult,
  MarketAnalyticsResponse,
  MarketAnalyticsRow,
  PickAnalyticsResponse,
} from '../types/analytics.ts';
import type { AccaStrategy, GroundingSource, MarketType } from '../types/fixtures.ts';
import type { LedgerSummary } from '../types/ledger.ts';
import { apiFetch } from '../utils/api.ts';
import { MARKET_SELECTION_CATALOG } from '../utils/marketSelection.ts';
import {
  SORT_DESC,
  makeSortHandler,
  sortRows,
  type SortState,
} from '../utils/tableSort.ts';
import { TicketReplayPanel } from './TicketReplayPanel.tsx';
import { SourcesView } from './SourcesView.tsx';
import { PositiveRoiView } from './PositiveRoiView.tsx';
import { AnalyticsHeader } from './analytics/AnalyticsHeader.tsx';
import {
  AnalyticsSectionNav,
  analyticsSectionLabel,
  canAccessAnalyticsSection,
  resolveAnalyticsSection,
} from './analytics/AnalyticsSectionNav.tsx';
import type { UserRole } from '../types/user.ts';
import { BillingPanel } from './BillingPanel.tsx';
import { AnalyticsSummaryCards } from './analytics/AnalyticsSummaryCards.tsx';
import { FeaturedPicksTable } from './analytics/FeaturedPicksTable.tsx';
import { MarketAnalyticsTable } from './analytics/MarketAnalyticsTable.tsx';
import { SlateFilterPerformanceView } from './analytics/SlateFilterPerformanceView.tsx';
import { HitRateScreenView } from './analytics/HitRateScreenView.tsx';
import { LockedRulesMonitorView } from './analytics/LockedRulesMonitorView.tsx';
import { Acca80ScreenView } from './analytics/Acca80ScreenView.tsx';
import { RulebookView } from './analytics/RulebookView.tsx';
import { CumulativePnlSection } from './analytics/CumulativePnlSection.tsx';
import { PerformanceDashboardView } from './analytics/PerformanceDashboardView.tsx';
import { MethodologySafetyView } from './analytics/MethodologySafetyView.tsx';
import { ModelPerformancePanel } from './analytics/ModelPerformancePanel.tsx';
import { SettledPicksView } from './analytics/SettledPicksView.tsx';
import {
  aggregateModelRecord,
  summariseFamilyRecords,
} from '../utils/slateDesk.ts';
import { EmptyState, LoadingState } from './ui/States.tsx';
import {
  FEATURED_ACCESSORS,
  FEATURED_SOURCE_ORDER,
  SELECTION_ACCESSORS,
  bySelectionLabel,
  emptyFeaturedSelectionRow,
  emptySelectionRow,
  normalizeAnalytics,
  summarize,
  type FeaturedGroup,
  type MarketGroup,
} from './analytics/analyticsModel.ts';

/** Parses an optional positive decimal filter value; blank or invalid is off. */
function parsePositiveInput(value: string): number | null {
  const trimmed = value.trim();
  if (trimmed === '') return null;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

interface AnalyticsViewProps {
  strategy: AccaStrategy;
  strategyName: string;
  /** Current ticket controls, so the ticket replay can describe this shape too. */
  minOdds: number;
  maxLegs: number;
  /** Grounding citations for the current slate, shown under the Sources tab. */
  sources: GroundingSource[];
  displayDate: string;
  cachedAt: string;
  /** Deep-linkable page selected in the analytics tab strip. */
  activeSection?: string;
  onSectionChange: (id: string) => void;
  onGoToSlate: () => void;
  /** Used by the Research evidence section. */
  selectedDate?: string;
  todayDate?: string;
  slateRefreshKey?: number;
  /** Current access tier; Pro-only analytics pages stay locked for Free. */
  role?: UserRole;
}

export function AnalyticsView({
  strategy,
  strategyName,
  minOdds,
  maxLegs,
  sources,
  displayDate,
  cachedAt,
  activeSection,
  onSectionChange,
  onGoToSlate,
  selectedDate,
  todayDate,
  slateRefreshKey = 0,
  role = 'free',
}: AnalyticsViewProps) {
  const currentSection = resolveAnalyticsSection(activeSection);
  const sectionLocked = !canAccessAnalyticsSection(role, currentSection);
  const [data, setData] = useState<PickAnalyticsResponse | null>(null);
  const [ledger, setLedger] = useState<LedgerSummary | null>(null);
  const [ledgerLoading, setLedgerLoading] = useState(true);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [staleResponse, setStaleResponse] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);
  const [forceRefresh, setForceRefresh] = useState(false);
  const [refreshingTables, setRefreshingTables] = useState(false);
  const [lastChecked, setLastChecked] = useState<string | null>(null);
  const [refreshError, setRefreshError] = useState<string | null>(null);
  const [showEmptySelections, setShowEmptySelections] = useState(false);
  const [researchSection, setResearchSection] = useState('overview');
  const [showEmptyFeaturedSelections, setShowEmptyFeaturedSelections] =
    useState(false);
  const [minProbability, setMinProbability] = useState(0);
  const [minOddsInput, setMinOddsInput] = useState('');
  // Debounced floor sent to the server, and the pick-level odds-filtered slice.
  const [minOddsFloor, setMinOddsFloor] = useState<number | null>(null);
  const [marketFilterData, setMarketFilterData] =
    useState<MarketAnalyticsResponse | null>(null);
  const [marketFilterLoading, setMarketFilterLoading] = useState(false);
  const [marketFilterError, setMarketFilterError] = useState<string | null>(
    null
  );
  // Groups start collapsed; only the roll-up rows are visible until expanded.
  const [expandedMarketGroups, setExpandedMarketGroups] = useState<
    Record<string, boolean>
  >({});
  // The settled section reads both the featured archive and the shadow ledger
  // (as fallback). The ledger is independent of the analytics cache.
  useEffect(() => {
    let cancelled = false;
    setLedgerLoading(true);
    apiFetch<LedgerSummary>('/api/ledger/summary')
      .then((summary) => {
        if (cancelled) return;
        setLedger(
          summary && typeof summary.settledStake === 'number'
            ? summary
            : null
        );
      })
      .catch(() => {
        if (!cancelled) setLedger(null);
      })
      .finally(() => {
        if (!cancelled) setLedgerLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);
  const [expandedFeaturedGroups, setExpandedFeaturedGroups] = useState<
    Record<string, boolean>
  >({});
  // No active column keeps the canonical market/selection order from the API.
  const [sort, setSort] = useState<SortState>({
    key: null,
    direction: SORT_DESC,
  });
  const [featuredSort, setFeaturedSort] = useState<SortState>({
    key: null,
    direction: SORT_DESC,
  });

  const handleMarketSort = makeSortHandler(setSort, SORT_DESC);
  const handleFeaturedSort = makeSortHandler(setFeaturedSort, SORT_DESC);

  const toggleMarketGroup = (key: string) =>
    setExpandedMarketGroups((current) => ({ ...current, [key]: !current[key] }));
  const toggleFeaturedGroup = (key: string) =>
    setExpandedFeaturedGroups((current) => ({
      ...current,
      [key]: !current[key],
    }));

  /** Merge freshly published results into the archive, then reload every table. */
  const runRefresh = useCallback(async (force: boolean) => {
    setRefreshingTables(true);
    setRefreshError(null);
    try {
      const result = await apiFetch<AnalyticsRefreshResult>(
        '/api/analytics/refresh',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({}),
        }
      );
      setLastChecked(new Date().toISOString());
      if (result?.errors?.length) setRefreshError(result.errors.join(' · '));
      if (result?.changedDates?.length || force) {
        setForceRefresh(force);
        setRefreshKey((key) => key + 1);
      } else {
        // Nothing new landed. Drop a previous force flag so later reloads can
        // use the cache again; the tables keep the data they already have.
        setForceRefresh(false);
      }
    } catch (err) {
      setLastChecked(new Date().toISOString());
      setRefreshError(
        err instanceof Error ? err.message : 'Could not check for new results.'
      );
    } finally {
      setRefreshingTables(false);
    }
  }, []);

  const refreshFlightRef = useRef<Promise<void> | null>(null);
  const pendingForceRef = useRef(false);

  /**
   * One refresh at a time: mount, the two-minute poll and tab visibility can
   * all fire together. The endpoint is time-gated server-side, but coalescing
   * here stops duplicate client requests. A forced click during an in-flight
   * check is queued rather than dropped, so an explicit Reload still lands.
   */
  const refreshTables = useCallback(
    (force = false): Promise<void> => {
      if (refreshFlightRef.current) {
        if (force) pendingForceRef.current = true;
        return refreshFlightRef.current;
      }
      const flight = runRefresh(force).finally(() => {
        refreshFlightRef.current = null;
        if (pendingForceRef.current) {
          pendingForceRef.current = false;
          void refreshTables(true);
        }
      });
      refreshFlightRef.current = flight;
      return flight;
    },
    [runRefresh]
  );

  // A finished match changes the archive without this tab visiting a slate, so
  // check on load, while open, and as soon as the tab becomes visible again.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    void refreshTables(false);
    const interval = window.setInterval(
      () => void refreshTables(false),
      2 * 60 * 1000
    );
    const onVisibility = () => {
      if (document.visibilityState === 'visible') void refreshTables(false);
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.clearInterval(interval);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [refreshTables]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    void (async () => {
      try {
        const result = await apiFetch<PickAnalyticsResponse>(
          '/api/analytics/picks',
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ strategy, force: forceRefresh }),
          }
        );
        if (!cancelled) {
          const normalized = normalizeAnalytics(result);
          setStaleResponse(normalized.staleResponse);
          setData(normalized.data);
        }
      } catch (err) {
        if (!cancelled) {
          setError(
            err instanceof Error ? err.message : 'Could not load analytics.'
          );
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [strategy, refreshKey, forceRefresh]);

  const parsedMinOdds = useMemo(
    () => parsePositiveInput(minOddsInput),
    [minOddsInput]
  );

  // Debounce the server request while the user types an odds floor.
  useEffect(() => {
    if (parsedMinOdds === null) {
      setMinOddsFloor(null);
      return;
    }
    const timer = window.setTimeout(() => setMinOddsFloor(parsedMinOdds), 250);
    return () => window.clearTimeout(timer);
  }, [parsedMinOdds]);

  useEffect(() => {
    if (minOddsFloor === null) {
      setMarketFilterData(null);
      setMarketFilterError(null);
      setMarketFilterLoading(false);
      return;
    }
    if (!data) return;
    let cancelled = false;
    setMarketFilterLoading(true);
    setMarketFilterError(null);
    apiFetch<MarketAnalyticsResponse>('/api/analytics/markets', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ strategy, minOdds: minOddsFloor }),
    })
      .then((result) => {
        if (!cancelled) setMarketFilterData(result);
      })
      .catch((err) => {
        if (!cancelled) {
          setMarketFilterError(
            err instanceof Error ? err.message : 'Could not filter by odds.'
          );
          setMarketFilterData(null);
        }
      })
      .finally(() => {
        if (!cancelled) setMarketFilterLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [strategy, minOddsFloor, data]);

  const featuredSummary = useMemo(
    () => (data ? summarize(data.featured) : null),
    [data]
  );
  const marketSummary = useMemo(
    () => (data ? summarize(data.marketsByType) : null),
    [data]
  );
  const filteredMarketData = minOddsFloor !== null ? marketFilterData : null;
  const marketRowsForTable =
    filteredMarketData?.marketsBySelection ?? data?.marketsBySelection ?? [];
  const marketTypesForTable =
    filteredMarketData?.marketsByType ?? data?.marketsByType ?? [];
  const displayedMarketSummary = useMemo(
    () => (data ? summarize(marketTypesForTable) : null),
    [data, marketTypesForTable]
  );
  const familyRecords = useMemo(
    () => summariseFamilyRecords(data?.marketsByType ?? []),
    [data]
  );
  const modelRecord = useMemo(
    () => aggregateModelRecord(familyRecords),
    [familyRecords]
  );
  const marketGroups = useMemo<MarketGroup[]>(() => {
    if (!data) return [];
    const byType = new Map<MarketType, MarketAnalyticsRow[]>();
    for (const row of marketRowsForTable) {
      const list = byType.get(row.marketType) ?? [];
      list.push(row);
      byType.set(row.marketType, list);
    }
    const passesProbability = (row: MarketAnalyticsRow) =>
      minProbability === 0 ||
      (row.avgProbability !== null && row.avgProbability >= minProbability);
    // Synthetic "no picks yet" catalogue rows carry no odds sample, so an
    // active odds floor hides them instead of listing placeholder lines.
    const passesOddsFloor = (row: MarketAnalyticsRow) =>
      minOddsFloor === null || row.settled > 0;

    const groups: MarketGroup[] = [];
    for (const typeRow of sortRows(marketTypesForTable, sort, SELECTION_ACCESSORS)) {
      const priced = byType.get(typeRow.marketType) ?? [];
      let selections = priced;
      if (showEmptySelections) {
        const byKey = new Map(priced.map((row) => [row.key, row]));
        selections = MARKET_SELECTION_CATALOG.filter(
          (selection) => selection.marketType === typeRow.marketType
        ).map(
          (selection) => byKey.get(selection.key) ?? emptySelectionRow(selection)
        );
      }
      const matching = sortRows(selections, sort, SELECTION_ACCESSORS).filter(
        (row) => passesProbability(row) && passesOddsFloor(row)
      );
      // A market type stays visible when at least one of its selections clears
      // the floor, even when the type's own average does not.
      if (matching.length === 0) continue;
      groups.push({ typeRow, selections: matching });
    }
    return groups;
  }, [
    data,
    marketRowsForTable,
    marketTypesForTable,
    sort,
    showEmptySelections,
    minProbability,
    minOddsFloor,
  ]);

  const featuredGroups = useMemo<FeaturedGroup[]>(() => {
    if (!data) return [];
    const bySource = new Map<
      FeaturedGroup['source'],
      (typeof data.featuredBySelection)[number][]
    >();
    for (const row of data.featuredBySelection) {
      const list = bySource.get(row.source) ?? [];
      list.push(row);
      bySource.set(row.source, list);
    }
    return data.featured.map((row, index) => {
      const source =
        FEATURED_SOURCE_ORDER[index] ?? (row.key as FeaturedGroup['source']);
      // Canonical order matches the individual-market table: 1X2, goals
      // ladder, BTTS, Double Chance, Draw No Bet, then anything unfamiliar.
      const priced = [...(bySource.get(source) ?? [])].sort(bySelectionLabel);
      let selections = priced;
      if (showEmptyFeaturedSelections) {
        const bySelection = new Map(
          priced.map((selection) => [selection.selectionKey, selection])
        );
        const catalogKeys = new Set(
          MARKET_SELECTION_CATALOG.map((selection) => selection.key)
        );
        selections = [
          ...MARKET_SELECTION_CATALOG.map(
            (selection) =>
              bySelection.get(selection.key) ??
              emptyFeaturedSelectionRow(source, selection)
          ),
          // The resolver keeps unfamiliar bets in their own stable row; do not
          // lose them just because they are outside the published catalogue.
          ...priced.filter((row) => !catalogKeys.has(row.selectionKey)),
        ];
      }
      return {
        source,
        row,
        selections: sortRows(selections, featuredSort, FEATURED_ACCESSORS),
      };
    });
  }, [data, featuredSort, showEmptyFeaturedSelections]);

  const selectionInsight = useMemo(() => {
    const qualified = marketRowsForTable.filter(
      (row) => row.settled >= 20 && row.roi !== null
    );
    if (qualified.length === 0) return null;
    const byRoi = [...qualified].sort((a, b) => (b.roi ?? 0) - (a.roi ?? 0));
    return {
      best: byRoi[0],
      worst: byRoi[byRoi.length - 1],
    };
  }, [marketRowsForTable]);

  const matchingSelectionCount = marketGroups.reduce(
    (total, group) => total + group.selections.length,
    0
  );
  const allMarketsExpanded =
    marketGroups.length > 0 &&
    marketGroups.every((group) => expandedMarketGroups[group.typeRow.key]);
  const allFeaturedExpanded =
    featuredGroups.length > 0 &&
    featuredGroups.every((group) => expandedFeaturedGroups[group.source]);

  const refreshNow = () => void refreshTables(true);

  return (
    <section aria-label="Analytics" className="space-y-6">
      <AnalyticsHeader
        strategyName={strategyName}
        data={data}
        error={error}
        refreshError={refreshError}
        staleResponse={staleResponse}
        loading={loading}
        refreshingTables={refreshingTables}
        lastChecked={lastChecked}
        onRefresh={refreshNow}
        onGoToSlate={onGoToSlate}
      />
      <AnalyticsSectionNav
        activeId={currentSection}
        onSelect={onSectionChange}
        role={role}
      />

      {sectionLocked ? (
        <section
          aria-label="Pro feature"
          className="mx-auto max-w-2xl space-y-4 rounded-xl border border-amber-200 bg-amber-50 p-6"
        >
          <div className="text-center">
            <span className="inline-block rounded bg-amber-100 px-2 py-0.5 text-xs font-semibold uppercase tracking-wide text-amber-800">
              Pro feature
            </span>
            <h2 className="mt-3 text-xl font-semibold text-slate-900">
              {analyticsSectionLabel(currentSection)} is part of Pro
            </h2>
            <p className="mt-2 text-sm text-slate-600">
              Upgrade to Pro to open the full analytics evidence screens.
            </p>
          </div>
          <BillingPanel />
          <div className="text-center">
            <button
              type="button"
              onClick={() => onSectionChange('summary')}
              className="inline-flex items-center rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-semibold text-slate-700 transition-colors hover:bg-slate-50 cursor-pointer"
            >
              Back to Summary
            </button>
          </div>
        </section>
      ) : currentSection === 'sources' ? (
        <SourcesView
          sources={sources}
          displayDate={displayDate}
          cachedAt={cachedAt}
          onGoToSlate={onGoToSlate}
        />
      ) : currentSection === 'methodology' ? (
        <MethodologySafetyView />
      ) : currentSection === 'filters' ? (
        <SlateFilterPerformanceView refreshKey={refreshKey} />
      ) : currentSection === 'hit-rate' ? (
        <HitRateScreenView
          selectedDate={selectedDate ?? todayDate ?? ''}
          todayDate={todayDate ?? selectedDate ?? ''}
          refreshKey={refreshKey}
        />
      ) : currentSection === 'locked-rules' ? (
        <LockedRulesMonitorView refreshKey={refreshKey} />
      ) : currentSection === 'acca-80' ? (
        <Acca80ScreenView
          selectedDate={selectedDate ?? todayDate ?? ''}
          todayDate={todayDate ?? selectedDate ?? ''}
          refreshKey={refreshKey}
        />
      ) : currentSection === 'rulebook' ? (
        <RulebookView
          selectedDate={selectedDate ?? todayDate ?? ''}
          todayDate={todayDate ?? selectedDate ?? ''}
          refreshKey={refreshKey}
        />
      ) : currentSection === 'settled' ? (
        <SettledPicksView
          analytics={data}
          analyticsLoading={loading}
          ledger={ledger}
          ledgerLoading={ledgerLoading}
        />
      ) : loading && !data ? (
        <LoadingState label="Loading global analytics archive…" count={6} />
      ) : !data ? (
        <EmptyState
          title="No analytics available yet"
          description="Rebuild the archive with settled results to see hit rates, net P&L and ROI. Results appear after matchdays settle — refresh the archive."
          action={
            <button
              type="button"
              onClick={refreshNow}
              className="rounded-lg bg-emerald-700 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-800 cursor-pointer"
            >
              Refresh archive
            </button>
          }
        />
      ) : data.sampleDates === 0 ? (
        <EmptyState
          title="No settled picks in the archive yet"
          description="Once matchdays finish and results are collected, their hit rate, net P&L and ROI will appear here. Refresh the archive after new results settle."
          action={
            <button
              type="button"
              onClick={refreshNow}
              className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
            >
              Refresh archive
            </button>
          }
        />
      ) : (
        <>
          {currentSection === 'performance' && (
            <PerformanceDashboardView
              data={data}
              ledger={ledger}
              strategyName={strategyName}
            />
          )}

          {currentSection === 'summary' && (
            <>
              <AnalyticsSummaryCards
                data={data}
                featuredSummary={featuredSummary!}
                marketSummary={marketSummary!}
              />
              <ModelPerformancePanel
                familyRecords={familyRecords}
                modelRecord={modelRecord}
              />
              <CumulativePnlSection days={data.daily} />
            </>
          )}

          {currentSection === 'featured' && (
            <FeaturedPicksTable
              groups={featuredGroups}
              summary={featuredSummary!}
              totalSettled={data.featured.reduce(
                (sum, row) => sum + row.settled,
                0
              )}
              strategyName={strategyName}
              sort={featuredSort}
              onSort={handleFeaturedSort}
              expandedGroups={expandedFeaturedGroups}
              onToggleGroup={toggleFeaturedGroup}
              onToggleAll={() =>
                setExpandedFeaturedGroups(
                  allFeaturedExpanded
                    ? {}
                    : Object.fromEntries(
                        featuredGroups.map((group) => [group.source, true])
                      )
                )
              }
              allExpanded={allFeaturedExpanded}
              showEmpty={showEmptyFeaturedSelections}
              onShowEmptyChange={setShowEmptyFeaturedSelections}
            />
          )}

          {currentSection === 'markets' && (
            <MarketAnalyticsTable
              groups={marketGroups}
              summary={displayedMarketSummary!}
              totalPicks={
                filteredMarketData?.marketPicks ?? data.marketPicks
              }
              insight={selectionInsight}
              sort={sort}
              onSort={handleMarketSort}
              expandedGroups={expandedMarketGroups}
              onToggleGroup={toggleMarketGroup}
              onToggleAll={() =>
                setExpandedMarketGroups(
                  allMarketsExpanded
                    ? {}
                    : Object.fromEntries(
                        marketGroups.map((group) => [group.typeRow.key, true])
                      )
                )
              }
              allExpanded={allMarketsExpanded}
              showEmpty={showEmptySelections}
              onShowEmptyChange={setShowEmptySelections}
              minProbability={minProbability}
              onMinProbabilityChange={setMinProbability}
              minOddsInput={minOddsInput}
              minOdds={parsedMinOdds}
              onMinOddsInputChange={setMinOddsInput}
              oddsFilterLoading={
                minOddsFloor !== null &&
                (marketFilterLoading || parsedMinOdds !== minOddsFloor)
              }
              oddsFilterError={marketFilterError}
              matchingSelectionCount={matchingSelectionCount}
            />
          )}

          {currentSection === 'replay' && (
            <section id="replay" aria-label="Ticket replay">
              <TicketReplayPanel
                strategy={strategy}
                minOdds={minOdds}
                maxLegs={maxLegs}
                refreshKey={refreshKey}
              />
            </section>
          )}

          {currentSection === 'research' && (
            <PositiveRoiView
              strategy={strategy}
              selectedDate={selectedDate ?? ''}
              displayDate={displayDate}
              todayDate={todayDate ?? selectedDate ?? ''}
              refreshKey={slateRefreshKey}
              activeSection={researchSection}
              onSectionChange={setResearchSection}
              onGoToSlate={onGoToSlate}
              showResearchTabs={true}
            />
          )}

        </>
      )}
    </section>
  );
}
