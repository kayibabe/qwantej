import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertCircle } from 'lucide-react';
import { TopBar } from './components/TopBar.tsx';
import {
  findNavItem,
  isTabAccessible,
  type ActiveTab,
} from './types/navigation.ts';
import { LOCAL_PROFILE } from './lib/localIdentity.ts';
import { fetchMe, login as apiLogin, register as apiRegister, logout as apiLogout, toProfile, type AuthUser } from './utils/authApi.ts';
import { AuthPanel } from './components/AuthPanel.tsx';
import { BillingPanel } from './components/BillingPanel.tsx';
import { ChangePasswordPanel } from './components/ChangePasswordPanel.tsx';
import { PublicTrackRecord } from './components/PublicTrackRecord.tsx';
import { AlertsPanel } from './components/AlertsPanel.tsx';
import { SideMenu } from './components/SideMenu.tsx';
import { DateNavigator } from './components/DateNavigator.tsx';
import { DatePickerControl } from './components/DatePickerControl.tsx';
import { FixtureBoard } from './components/FixtureBoard.tsx';
import { AccaTicketSlip } from './components/AccaTicketSlip.tsx';
import { ErrorState, LoadingState } from './components/ui/States.tsx';
import { MatchdayDesk } from './components/slate/MatchdayDesk.tsx';
import { MatchDetailProvider } from './components/fixtures/MatchDetailProvider.tsx';
import { OddsFormatProvider } from './components/ui/OddsFormat.tsx';
import { ThemeProvider } from './context/ThemeContext.tsx';
import type { SlateDeskSection } from './utils/slateDesk.ts';

// Secondary views are loaded on demand so the matchday slate stays the small,
// immediate entry point. Shared types and slate helpers remain in the shell.
const CuratedAccaView = lazy(() =>
  import('./components/CuratedAccaView.tsx').then((m) => ({ default: m.CuratedAccaView }))
);
const PickGuideView = lazy(() =>
  import('./components/PickGuideView.tsx').then((m) => ({ default: m.PickGuideView }))
);
const SavedSlipsView = lazy(() =>
  import('./components/SavedSlipsView.tsx').then((m) => ({ default: m.SavedSlipsView }))
);
const AnalyticsView = lazy(() =>
  import('./components/AnalyticsView.tsx').then((m) => ({ default: m.AnalyticsView }))
);
const RoiResearchView = lazy(() =>
  import('./components/PositiveRoiView.tsx').then((m) => ({ default: m.PositiveRoiView }))
);
const PositiveReadMatches = lazy(() =>
  import('./components/analytics/PositiveReadMatches.tsx').then((m) => ({ default: m.PositiveReadMatches }))
);
const AiView = lazy(() =>
  import('./components/AiView.tsx').then((m) => ({ default: m.AiView }))
);
const FormulaResearchView = lazy(() =>
  import('./components/admin/FormulaResearchView.tsx').then((m) => ({ default: m.FormulaResearchView }))
);
import type { AiTicketLeg } from './types/ai.ts';
import type { PositiveReadPick } from './types/analytics.ts';
import type { MatchDetailResponse } from './types/matchDetail.ts';
import type {
  AccaLeg,
  AccaStrategy,
  AiDeskTicketFilters,
  BuilderSlipFilters,
  DailySlateResponse,
  Fixture,
  MarketOption,
  MarketTicketTierId,
  SavedTicket,
} from './types/fixtures.ts';
import {
  buildLegsFromRefs,
  calculateTotalOdds,
} from './utils/accaMath.ts';
import {
  buildAccaToTargetOdds,
  OPEN_ENDED_LEGS,
} from './utils/accaEngine.ts';
import { isTicketAllowed } from './utils/marketPolicy.ts';
import {
  eligiblePositiveReadPicks,
  mergePositiveReadPicks,
} from './utils/positiveReadSlip.ts';
import { mergeResearchLegs } from './utils/researchSlip.ts';
import {
  originFromTicketName,
  ticketName,
  type SlipOrigin,
} from './utils/ticketNaming.ts';
import { aiDeskSlipName } from './utils/aiDeskNaming.ts';
import {
  builderFiltersFromControls,
  builderSlipName,
} from './utils/builderSlipNaming.ts';
import { MAX_RECOMMENDED_LEGS } from './utils/ticketGuard.ts';
import {
  findDuplicateTicket,
  type TicketIdentity,
} from './utils/ticketIdentity.ts';
import {
  mergeTicketArchives,
  type TicketMergeResult,
} from './utils/ticketBackup.ts';
import { ticketDateIso, UNKNOWN_TICKET_MATCHDAY } from './utils/savedTicketGroups.ts';
import { apiFetch } from './utils/api.ts';
import { describeStrategy } from './utils/strategy.ts';
import {
  describeMarketTicketTier,
  isMarketTicketTierId,
} from './utils/marketAcca.ts';
import { TICKET_SHAPES, type TicketShape } from './utils/ticketShapes.ts';
import { isPreMatchFixture } from './utils/priceQuality.ts';
import { hasChangedResult, overlayResults } from './utils/resultOverlay.ts';
import {
  loadSlateFilterState,
  saveSlateFilterState,
} from './utils/slateFilterState.ts';
import type { SlateFilterState } from './utils/slateFilterState.ts';
import {
  detectFilterPreset,
  loadPresetPreference,
  presetFilters,
  savePresetPreference,
} from './utils/slateFilterPresets.ts';
import type { SlateFilterPresetSelection } from './utils/slateFilterPresets.ts';
import {
  parseAppUrlState,
  writeAppUrl,
} from './utils/urlState.ts';
import {
  loadFixtureSnapshots,
  mergeFixturesIntoSnapshots,
  persistFixtureSnapshots,
  withSnapshot,
  type FixtureSnapshots,
} from './utils/fixtureSnapshots.ts';
import {
  readCachedSlate,
  writeCachedSlate,
} from './utils/slateClientCache.ts';
import {
  getClientLocalIsoDate,
  guardLegs,
  loadLocalTickets,
  loadSlateControls,
  persistSlateControls,
} from './utils/appBootstrap.ts';
import { useDeepAnalysis } from './hooks/useDeepAnalysis.ts';
import { useTicketArchiveSync } from './hooks/useTicketArchiveSync.ts';

export default function App() {
  const todayDate = getClientLocalIsoDate();
  // Tab, matchday and filter preset are deep-linkable (see utils/urlState.ts).
  const [initialUrl] = useState(() =>
    parseAppUrlState(
      typeof window === 'undefined' ? '' : window.location.search,
      todayDate
    )
  );
  const [initialControls] = useState(loadSlateControls);
  const [selectedDate, setSelectedDate] = useState<string>(
    initialUrl.date ?? todayDate
  );
  const [activeTab, setActiveTab] = useState<ActiveTab>(initialUrl.tab);
  const [activeSection, setActiveSection] = useState<string | undefined>(
    initialUrl.section
  );
  // Slate section links may point at content that renders after the slate loads.
  const pendingSectionRef = useRef<string | null>(initialUrl.section ?? null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [strategy, setStrategy] = useState<AccaStrategy>(initialControls.strategy);
  const [minOdds, setMinOdds] = useState<number>(initialControls.minOdds);
  const [maxLegs, setMaxLegs] = useState<number>(initialControls.maxLegs);
  const [marketTier, setMarketTier] = useState<MarketTicketTierId | null>(
    initialControls.marketTier
  );
  const [stake, setStake] = useState<number>(1);
  /**
   * How far the last auto-build got: idle when it reached the target (or was
   * never short), exhausted when the qualified pool ran out, and
   * research-exhausted when even the non-qualified override ran out.
   */
  const [boostState, setBoostState] = useState<
    'idle' | 'exhausted' | 'research-exhausted'
  >('idle');

  const [slate, setSlate] = useState<DailySlateResponse | null>(null);
  // A response for a different matchday must never reach a view, the date bar
  // or a slip handler while the newly selected date is still loading.
  const viewSlate = slate?.date === selectedDate ? slate : null;
  const [selectedLegs, setSelectedLegs] = useState<AccaLeg[]>([]);
  /** Carried into the saved ticket name so research slips stay traceable. */
  const [slipOrigin, setSlipOriginState] = useState<SlipOrigin>('slate');
  /** Suggested name shown in review and saved unchanged. */
  const [slipName, setSlipName] = useState<string | null>(() =>
    builderSlipName(
      builderFiltersFromControls(
        initialControls.strategy,
        initialControls.minOdds,
        initialControls.marketTier
      )
    )
  );
  /** Structured AI Desk filters for long-run filter performance tracking. */
  const [aiFilters, setAiFilters] = useState<AiDeskTicketFilters | null>(null);
  /** Structured Accumulator Ticket controls behind the builder name. */
  const [builderFilters, setBuilderFilters] = useState<BuilderSlipFilters | null>(
    () =>
      builderFiltersFromControls(
        initialControls.strategy,
        initialControls.minOdds,
        initialControls.marketTier
      )
  );
  /** Records a builder-origin slip and its current shape/strategy/target. */
  const applyBuilderProvenance = useCallback(
    (
      nextStrategy: AccaStrategy,
      nextMinOdds: number,
      nextMarketTier: MarketTicketTierId | null
    ) => {
      const filters = builderFiltersFromControls(
        nextStrategy,
        nextMinOdds,
        nextMarketTier
      );
      setSlipOriginState('slate');
      setSlipName(builderSlipName(filters));
      setAiFilters(null);
      setBuilderFilters(filters);
    },
    []
  );
  /** Drops any suggested name/filter provenance for the new origin. */
  const resetSlipProvenance = useCallback((origin: SlipOrigin) => {
    setSlipOriginState(origin);
    setSlipName(null);
    setAiFilters(null);
    setBuilderFilters(null);
  }, []);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [isRecapturing, setIsRecapturing] = useState<boolean>(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  /** Bumped whenever a slate is applied so price-dependent research views refetch. */
  const [slateRefreshKey, setSlateRefreshKey] = useState(0);

  const {
    deepAnalyses,
    analyzingIds,
    analysisErrors,
    extraSources,
    handleRequestDeepAnalysis,
  } = useDeepAnalysis(selectedDate, viewSlate);
  const requestIdRef = useRef(0);
  const slateAbortRef = useRef<AbortController | null>(null);
  // Slate requests can start before saved controls arrive; this marks which
  // slate has already been reconciled with them.
  const prefRecomputedSlateRef = useRef('');
  /**
   * A slip loaded from the archive that belongs to another matchday. The
   * board moves to that matchday, and these legs win over that slate's own
   * recommendations when its response lands — otherwise the rebuild would
   * replace the loaded slip, and saving would stamp it with today's date.
   */
  const pendingLoadedTicketRef = useRef<SavedTicket | null>(null);

  const [savedTickets, setSavedTickets] = useState<SavedTicket[]>(loadLocalTickets);
  const savedTicketsRef = useRef(savedTickets);
  savedTicketsRef.current = savedTickets;
  /**
   * Slips this tab has seen on disk. A key outside this set belongs to
   * another tab and is never written or removed from here — see
   * utils/ticketArchive.ts for why a whole-archive write is unsafe.
   */
  const knownTicketIdsRef = useRef<Set<string>>(
    new Set(savedTickets.map((ticket) => ticket.id))
  );
  const [filterPreset, setFilterPreset] = useState<SlateFilterPresetSelection>(
    () => initialUrl.preset ?? loadPresetPreference()
  );
  const [filters, setFilters] = useState<SlateFilterState>(() =>
    initialUrl.preset && initialUrl.preset !== 'custom'
      ? presetFilters(initialUrl.preset)
      : loadSlateFilterState()
  );

  // Slate controls are read at fetch time from a ref so loading a cached slate
  // does not add them as refetch dependencies.
  const slateControlsRef = useRef({ strategy, minOdds, maxLegs, marketTier });
  slateControlsRef.current = { strategy, minOdds, maxLegs, marketTier };

  const [fixtureSnapshots, setFixtureSnapshots] = useState<FixtureSnapshots>(() =>
    loadFixtureSnapshots()
  );

  // Navigation writes history entries; date/preset changes only replace the
  // current one so typing or chip-clicking does not flood the back stack.
  const scrollPositionsRef = useRef<Partial<Record<ActiveTab, number>>>({});
  // Navigation still gets a history entry, but the URL is written in one place
  // (the sync effect below) rather than twice per click.
  const pendingHistoryPushRef = useRef(false);
  const navigate = useCallback(
    (tab: ActiveTab) => {
      if (tab === activeTab) return;
      scrollPositionsRef.current[activeTab] = window.scrollY;
      pendingHistoryPushRef.current = true;
      setActiveSection(undefined);
      pendingSectionRef.current = null;
      setActiveTab(tab);
      const target = scrollPositionsRef.current[tab] ?? 0;
      window.requestAnimationFrame(() => window.scrollTo({ top: target }));
    },
    [activeTab]
  );

  /** Section tabs swap the visible page, so start each one at the top. */
  const selectSection = useCallback((id: string) => {
    setActiveSection(id);
    window.requestAnimationFrame(() => window.scrollTo({ top: 0 }));
  }, []);

  useEffect(() => {
    const shouldPush = pendingHistoryPushRef.current;
    pendingHistoryPushRef.current = false;
    writeAppUrl(
      { tab: activeTab, date: selectedDate, preset: filterPreset, section: activeSection },
      shouldPush ? undefined : { replace: true }
    );
  }, [activeTab, selectedDate, filterPreset, activeSection]);

  useEffect(() => {
    const handlePopState = () => {
      const state = parseAppUrlState(window.location.search, todayDate);
      setActiveTab(state.tab);
      if (state.date) setSelectedDate(state.date);
      if (state.preset) {
        setFilterPreset(state.preset);
        const preset = state.preset;
        if (preset !== 'custom') {
          setFilters((current) => presetFilters(preset, current));
        }
      }
      setActiveSection(state.section);
      pendingSectionRef.current = state.section ?? null;
    };
    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, [todayDate]);

  // Restore the original Slate in-page subnav behaviour: a deep-linked section
  // may not exist until the slate renders, so re-assert the scroll briefly.
  useEffect(() => {
    const id = pendingSectionRef.current;
    if (!id || activeTab !== 'slate') return;
    if (id !== 'slate-filters' && id !== 'slate-results') return;

    const startedAt = Date.now();
    const deadlineMs = 8000;
    const quietMs = 700;
    let lastMutationAt = startedAt;
    let lastTop: number | null = null;
    let lastTopAt = startedAt;
    let hasScrolled = false;

    const scrollToTarget = () => {
      const target = document.getElementById(id);
      if (!target) return;
      target.scrollIntoView({ behavior: 'instant', block: 'start' });
      hasScrolled = true;
    };

    const observer = new MutationObserver(() => {
      lastMutationAt = Date.now();
    });
    observer.observe(document.body, { childList: true, subtree: true });

    const interval = window.setInterval(() => {
      const now = Date.now();
      if (now - startedAt >= deadlineMs) {
        scrollToTarget();
        observer.disconnect();
        window.clearInterval(interval);
        pendingSectionRef.current = null;
        return;
      }
      const target = document.getElementById(id);
      if (!target) return;
      const top = target.getBoundingClientRect().top + window.scrollY;
      const moved = lastTop === null || Math.abs(top - lastTop) > 1;
      if (moved) {
        lastTop = top;
        lastTopAt = now;
        scrollToTarget();
      } else if (
        hasScrolled &&
        now - lastTopAt >= quietMs &&
        now - lastMutationAt >= quietMs
      ) {
        scrollToTarget();
        observer.disconnect();
        window.clearInterval(interval);
        pendingSectionRef.current = null;
      }
    }, 100);

    return () => {
      observer.disconnect();
      window.clearInterval(interval);
    };
  }, [activeTab, activeSection]);

  // Keep Slate section links out of the URL hash; they sync the query state.
  useEffect(() => {
    const handleSectionClick = (event: MouseEvent) => {
      const anchor = (event.target as HTMLElement).closest<HTMLAnchorElement>(
        'a[data-section-link][href^="#"]'
      );
      if (!anchor) return;
      const id = anchor.getAttribute('href')?.slice(1);
      if (!id) return;
      event.preventDefault();
      setActiveSection(id);
      const target = document.getElementById(id);
      if (target) {
        target.scrollIntoView({ behavior: 'smooth', block: 'start' });
        pendingSectionRef.current = null;
      } else {
        pendingSectionRef.current = id;
      }
    };
    document.addEventListener('click', handleSectionClick);
    return () => document.removeEventListener('click', handleSectionClick);
  }, []);

  const applyFilterPreset = useCallback((id: SlateFilterPresetSelection) => {
    setFilterPreset(id);
    savePresetPreference(id);
    if (id !== 'custom') {
      setFilters((current) => presetFilters(id, current));
    }
  }, []);

  const handleFiltersChange = useCallback(
    (next: SlateFilterState) => {
      setFilters(next);
      const inferred = detectFilterPreset(next);
      setFilterPreset((current) => (current === inferred ? current : inferred));
      savePresetPreference(inferred);
    },
    []
  );

  // Saved tickets must keep their matchday even after the retention window.
  const savedTicketDatesRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    savedTicketDatesRef.current = new Set(
      savedTickets
        .map((ticket) => ticket.dateIso)
        .filter((date): date is string => Boolean(date))
    );
  }, [savedTickets]);

  useEffect(() => {
    persistFixtureSnapshots(fixtureSnapshots, savedTicketDatesRef.current);
  }, [fixtureSnapshots]);

  const {
    storageWarning: ticketStorageWarning,
    serverSync: ticketServerSync,
    syncToServer: syncTicketArchiveToServer,
  } = useTicketArchiveSync(savedTickets, setSavedTickets, knownTicketIdsRef);

  useEffect(() => {
    saveSlateFilterState(filters);
  }, [filters]);

  useEffect(() => {
    persistSlateControls({ strategy, minOdds, maxLegs, marketTier });
  }, [strategy, minOdds, maxLegs, marketTier]);

  const applySlateResponse = useCallback(
    (
      typed: DailySlateResponse,
      targetStrategy: AccaStrategy,
      targetMinOdds: number,
      targetMarketTier: MarketTicketTierId | null = null
    ) => {
      prefRecomputedSlateRef.current = '';
      setSlate(typed);
      setSlateRefreshKey((key) => key + 1);
      applyBuilderProvenance(
        targetStrategy,
        targetMinOdds,
        targetMarketTier ?? typed.marketTier ?? null
      );
      setBoostState('idle');
      setFixtureSnapshots((prev) =>
        withSnapshot(
          prev,
          typed.date,
          typed.fixtures,
          savedTicketDatesRef.current
        )
      );

      const initialLegs = buildLegsFromRefs(
        typed.fixtures,
        typed.recommendedLegIds,
        { marketPriced: Boolean(targetMarketTier || typed.marketTier) }
      );
      // Market-priced tiers are already fully built by the server; running
      // the legacy fair-floor/framework completion would silently drop legs.
      if (targetMarketTier || typed.marketTier) {
        setSelectedLegs(initialLegs);
        setBoostState('idle');
        return;
      }
      const built = buildAccaToTargetOdds(
        typed.fixtures,
        initialLegs,
        targetMinOdds,
        targetStrategy,
        OPEN_ENDED_LEGS
      );
      setSelectedLegs(guardLegs(built.legs));
      // The recommended slip is built open-ended too: a shortfall here means
      // the pool is already exhausted, so Boost must not promise more.
      setBoostState(
        !built.reached && built.poolExhausted ? 'exhausted' : 'idle'
      );
    },
    [applyBuilderProvenance]
  );

  const fetchSlateForDate = useCallback(
    async (
      targetDate: string,
      targetStrategy: AccaStrategy,
      targetMinOdds: number,
      targetMaxLegs: number,
      forceRefresh = false,
      recapturePrices = false,
      targetMarketTier: MarketTicketTierId | null = null
    ) => {
      // A rapid date change cancels the previous request instead of merely
      // ignoring its response after it has consumed server work.
      slateAbortRef.current?.abort();
      setIsRecapturing(recapturePrices);

      // The response carries control-derived picks, so the cache key includes
      // the controls that produced it (as well as the matchday).
      const cacheControls = {
        strategy: targetStrategy,
        minOdds: targetMinOdds,
        maxLegs: targetMaxLegs,
        marketTier: targetMarketTier,
      };
      const cached = forceRefresh
        ? null
        : readCachedSlate(targetDate, cacheControls);
      if (cached) {
        ++requestIdRef.current;
        setErrorMessage(null);
        setIsLoading(false);
        setIsRecapturing(false);
        applySlateResponse(
          cached,
          targetStrategy,
          targetMinOdds,
          targetMarketTier
        );
        return;
      }

      const controller = new AbortController();
      slateAbortRef.current = controller;
      // Ignore responses that land after a newer request (rapid date switching).
      const requestId = ++requestIdRef.current;
      setIsLoading(true);
      setErrorMessage(null);
      try {
        const typed = await apiFetch<DailySlateResponse>('/api/fixtures/today', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            date: targetDate,
            strategy: targetStrategy,
            minOdds: targetMinOdds,
            maxLegs: targetMaxLegs,
            marketTier: targetMarketTier ?? undefined,
            forceRefresh,
            recapturePrices,
          }),
          signal: controller.signal,
        });
        if (requestId !== requestIdRef.current) return;

        writeCachedSlate(targetDate, typed, cacheControls);
        applySlateResponse(
          typed,
          targetStrategy,
          targetMinOdds,
          targetMarketTier
        );
      } catch (err) {
        if (requestId === requestIdRef.current) {
          setErrorMessage(
            err instanceof Error
              ? err.message
              : 'Unable to retrieve the football schedule for this date.'
          );
        }
      } finally {
        if (requestId === requestIdRef.current) {
          setIsLoading(false);
          setIsRecapturing(false);
        }
      }
    },
    [applySlateResponse]
  );

  useEffect(() => () => slateAbortRef.current?.abort(), []);

  // Controls are restored from localStorage before the first render, so the
  // initial slate request can start immediately.
  useEffect(() => {
    const controls = slateControlsRef.current;
    fetchSlateForDate(
      selectedDate,
      controls.strategy,
      controls.minOdds,
      controls.maxLegs,
      false,
      false,
      controls.marketTier
    );
  }, [fetchSlateForDate, selectedDate]);

  // Rebuild legs from the current matchday's slate when a cached response lands.
  useEffect(() => {
    if (!viewSlate) return;
    const key = `${viewSlate.date}:${viewSlate.cachedAt}`;
    if (prefRecomputedSlateRef.current === key) return;
    prefRecomputedSlateRef.current = key;
    setBoostState('idle');

    // applySlateResponse always clears the key above, so this effect is the
    // one place a landing slate writes legs — which makes it the one place a
    // loaded slip can be held against the rebuild.
    const pending = pendingLoadedTicketRef.current;
    if (pending) {
      pendingLoadedTicketRef.current = null;
      if (ticketDateIso(pending) === viewSlate.date) {
        const pendingOrigin = originFromTicketName(pending.name) ?? 'slate';
        setSlipOriginState(pendingOrigin);
        setSlipName(
          pendingOrigin === 'ai-desk' ||
            (pendingOrigin === 'slate' && pending.builderFilters)
            ? pending.name
            : null
        );
        setAiFilters(
          pendingOrigin === 'ai-desk' ? pending.aiFilters ?? null : null
        );
        setBuilderFilters(
          pendingOrigin === 'slate' ? pending.builderFilters ?? null : null
        );
        setSelectedLegs(pending.legs);
        return;
      }
      // The user moved on to another matchday: the loaded slip no longer
      // applies and this slate's own picks take over.
    }

    applyBuilderProvenance(strategy, minOdds, marketTier);

    const initialLegs = buildLegsFromRefs(
      viewSlate.fixtures,
      viewSlate.recommendedLegIds,
      { marketPriced: marketTier !== null }
    );
    if (marketTier) {
      setSelectedLegs(initialLegs);
      setBoostState('idle');
    } else {
      const built = buildAccaToTargetOdds(
        viewSlate.fixtures,
        initialLegs,
        minOdds,
        strategy,
        OPEN_ENDED_LEGS
      );
      setSelectedLegs(guardLegs(built.legs));
      setBoostState(
        !built.reached && built.poolExhausted ? 'exhausted' : 'idle'
      );
    }
  }, [viewSlate, strategy, minOdds, marketTier, applyBuilderProvenance]);

  const handleChangeDate = (nextDate: string) => {
    setSelectedDate(nextDate);
    fetchSlateForDate(
      nextDate,
      strategy,
      minOdds,
      maxLegs,
      false,
      false,
      marketTier
    );
  };

  const resetMarketTierSelection = useCallback(() => {
    if (!marketTier) return;
    // The slate response must belong to this tier; if a request is still in
    // flight (or the user switched before it landed), refetch instead of
    // restoring another mode's recommended legs.
    if (!viewSlate || viewSlate.marketTier !== marketTier) {
      fetchSlateForDate(
        selectedDate,
        strategy,
        minOdds,
        maxLegs,
        false,
        false,
        marketTier
      );
      return;
    }
    applyBuilderProvenance(strategy, minOdds, marketTier);
    setSelectedLegs(
      buildLegsFromRefs(viewSlate.fixtures, viewSlate.recommendedLegIds, {
        marketPriced: true,
      })
    );
  }, [
    marketTier,
    viewSlate,
    fetchSlateForDate,
    selectedDate,
    strategy,
    minOdds,
    maxLegs,
    applyBuilderProvenance,
  ]);

  // Explicitly unfreezes the selected matchday: fresh odds, a new capture
  // stamp, and picks rebuilt from that book. Ordinary refreshes never do this.
  const handleRecapturePrices = () => {
    if (isRecapturing) return;
    fetchSlateForDate(
      selectedDate,
      strategy,
      minOdds,
      maxLegs,
      true,
      true,
      marketTier
    );
  };

  /** Applies a build and remembers how much room Boost still has. */
  const applyBuild = (
    built: ReturnType<typeof buildAccaToTargetOdds>,
    mode: 'qualified' | 'research' = 'qualified'
  ) => {
    setSelectedLegs(guardLegs(built.legs));
    if (built.reached) {
      setBoostState('idle');
      return;
    }
    if (mode === 'research') {
      setBoostState(built.poolExhausted ? 'research-exhausted' : 'exhausted');
      return;
    }
    setBoostState(built.poolExhausted ? 'exhausted' : 'idle');
  };


  const handleApplyShape = (shape: TicketShape) => {
    const nextMarketTier = shape.marketTier ?? null;
    setStrategy(shape.strategy);
    setMinOdds(shape.targetOdds);
    // Model shapes are open-ended; only a fixed market-priced portfolio
    // carries its own leg budget.
    if (shape.maxLegs !== undefined) {
      setMaxLegs(Math.min(shape.maxLegs, MAX_RECOMMENDED_LEGS));
    }
    setMarketTier(nextMarketTier);
    applyBuilderProvenance(shape.strategy, shape.targetOdds, nextMarketTier);

    if (nextMarketTier) {
      // Market-priced tiers come from the server's shared portfolio builder.
      setBoostState('idle');
      fetchSlateForDate(
        selectedDate,
        shape.strategy,
        shape.targetOdds,
        shape.maxLegs ?? maxLegs,
        false,
        false,
        nextMarketTier
      );
      return;
    }
    if (!viewSlate) return;
    const locked = selectedLegs.filter((leg) => leg.locked);
    applyBuild(
      buildAccaToTargetOdds(
        viewSlate.fixtures,
        locked,
        shape.targetOdds,
        shape.strategy,
        OPEN_ENDED_LEGS
      )
    );
  };

  const handleToggleMarket = (fixture: Fixture, market: MarketOption) => {
    // A price on a live or finished match is not a bet that can be placed.
    if (!isPreMatchFixture(fixture)) return;
    // Analytics-only selections cannot enter a new ticket. The fair-probability
    // floor stays with auto-build and the Recommended badge: a manual pick is
    // the user's call, and the tile still shows the floor as guidance.
    if (!isTicketAllowed(market, fixture)) return;
    // The framework is guidance for manual picks, not a gate on them: its
    // decision stays on the leg and the tile, while the auto-builder still
    // admits QUALIFIED markets only.

    setSelectedLegs((prev) => {
      const existing = prev.find((l) => l.fixtureId === fixture.id);
      if (existing && existing.marketId === market.id) {
        return prev.filter((l) => l.fixtureId !== fixture.id);
      }

      const nextLeg: AccaLeg = {
        fixtureId: fixture.id,
        homeTeam: fixture.homeTeam,
        awayTeam: fixture.awayTeam,
        competition: fixture.competition,
        matchDate: fixture.matchDate,
        kickoffTime: fixture.kickoffTime,
        marketId: market.id,
        marketLabel: market.label,
        marketType: market.marketType,
        odds: market.odds,
        impliedProbability: market.impliedProbability,
        fairProbability: market.fairProbability,
        rationale: market.rationale,
        framework: market.framework,
        locked: existing?.locked ?? false,
        manual: true,
      };

      if (existing) {
        return prev.map((l) => (l.fixtureId === fixture.id ? nextLeg : l));
      }
      return [...prev, nextLeg];
    });
    // A manual pick changes the ticket, so a previous "pool exhausted" note
    // may no longer describe it.
    setBoostState('idle');
  };

  const handleRemoveLeg = (fixtureId: string) => {
    setSelectedLegs((prev) => prev.filter((l) => l.fixtureId !== fixtureId));
    setBoostState('idle');
  };

  /** Empties the ticket without touching the saved-ticket archive. */
  const handleClearLegs = () => {
    setSelectedLegs([]);
    resetSlipProvenance('slate');
    setBoostState('idle');
  };

  const handleToggleLock = (fixtureId: string) => {
    setSelectedLegs((prev) =>
      prev.map((l) =>
        l.fixtureId === fixtureId ? { ...l, locked: !l.locked } : l
      )
    );
  };

  const handleAutoCompleteToTarget = () => {
    if (!viewSlate) return;
    if (marketTier) {
      resetMarketTierSelection();
      return;
    }
    applyBuilderProvenance(strategy, minOdds, marketTier);
    applyBuild(
      buildAccaToTargetOdds(
        viewSlate.fixtures,
        selectedLegs,
        minOdds,
        strategy,
        OPEN_ENDED_LEGS
      )
    );
  };

  /**
   * Explicit research override: once the qualified pool is exhausted, admit
   * assessed markets that failed the framework gate to reach the target. The
   * ticket labels every such leg as research, never as a recommendation.
   */
  const handleResearchBoost = () => {
    if (!viewSlate) return;
    if (marketTier) {
      resetMarketTierSelection();
      return;
    }
    applyBuilderProvenance(strategy, minOdds, marketTier);
    applyBuild(
      buildAccaToTargetOdds(
        viewSlate.fixtures,
        selectedLegs,
        minOdds,
        strategy,
        OPEN_ENDED_LEGS,
        { allowUnqualified: true }
      ),
      'research'
    );
  };

  const handleRebuildUnlocked = () => {
    if (marketTier) {
      resetMarketTierSelection();
      return;
    }
    if (!viewSlate) return;
    applyBuilderProvenance(strategy, minOdds, marketTier);
    const locked = selectedLegs.filter((l) => l.locked);
    const unlockedIds = new Set(
      selectedLegs.filter((l) => !l.locked).map((l) => l.fixtureId)
    );

    // Rotate fixtures so unlocked picks try fresh matches first
    const rotatedFixtures = [
      ...viewSlate.fixtures.filter((f) => !unlockedIds.has(f.id)),
      ...viewSlate.fixtures.filter((f) => unlockedIds.has(f.id)),
    ];

    applyBuild(
      buildAccaToTargetOdds(
        rotatedFixtures,
        locked,
        minOdds,
        strategy,
        OPEN_ENDED_LEGS
      )
    );
  };

  const handleResetRecommended = () => {
    if (!viewSlate) return;
    applyBuilderProvenance(strategy, minOdds, marketTier);
    if (marketTier) {
      resetMarketTierSelection();
      return;
    }
    const recommended = buildLegsFromRefs(
      viewSlate.fixtures,
      viewSlate.recommendedLegIds
    );
    applyBuild(
      buildAccaToTargetOdds(
        viewSlate.fixtures,
        recommended,
        minOdds,
        strategy,
        OPEN_ENDED_LEGS
      )
    );
  };

  /** Pick Selection's audited shortlist enters the same slip as slate picks. */
  const handleApplyPickGuideLegs = (legs: AccaLeg[]) => {
    if (legs.length === 0) return;
    setMarketTier(null);
    resetSlipProvenance('slate');
    setSelectedLegs(guardLegs(legs));
    navigate('acca');
  };

  /**
   * AI-desk picks are research selections, like Positive Reads. They fold into
   * the slip without the recommendation cap; one leg per fixture still holds.
   * The desk stays put: the user opens Ticket Review when they are satisfied.
   */
  const handleApplyAiTicket = useCallback(
    (legs: AiTicketLeg[], filters?: AiDeskTicketFilters) => {
      if (!viewSlate || legs.length === 0) return;
      const built = buildLegsFromRefs(
        viewSlate.fixtures,
        legs.map((leg) => ({ fixtureId: leg.fixtureId, marketId: leg.marketId })),
        { researchDesk: true }
      );
      if (built.length === 0) return;
      setMarketTier(null);
      setSlipOriginState('ai-desk');
      setBuilderFilters(null);
      if (filters) {
        // Add-all always names the slip with its filters, even when the
        // board's auto-built slate legs were already on it.
        setSlipName(aiDeskSlipName(filters));
        setAiFilters(filters);
      } else if (slipOrigin !== 'ai-desk') {
        // A single-pick add keeps any filter provenance already on an AI slip.
        setSlipName(null);
        setAiFilters(null);
      }
      setSelectedLegs((prev) => mergeResearchLegs(prev, built));
    },
    [viewSlate, slipOrigin]
  );

  /**
   * Positive-read cards carry their own market and price, so they go straight
   * into the ticket. One pick per fixture: a later selection replaces the leg
   * already held for that match rather than creating a same-match combination.
   * Unlike the recommendation builders, this research path keeps every leg.
   */
  const handleAddPositiveReadPicks = useCallback((picks: PositiveReadPick[]): number => {
    const eligible = eligiblePositiveReadPicks(picks);
    if (eligible.length === 0) return 0;
    setMarketTier(null);
    resetSlipProvenance('positive-reads');
    setSelectedLegs((prev) => mergePositiveReadPicks(prev, eligible));
    return eligible.length;
  }, [resetSlipProvenance]);

  /**
   * Identity of the ticket now on screen: its selections, matchday and stake.
   * It is what lets the UI say "already saved" instead of offering a Save
   * button that would append the same bet record again.
   */
  const currentTicketIdentity = useMemo<TicketIdentity | null>(() => {
    if (selectedLegs.length === 0) return null;
    return {
      legs: selectedLegs,
      stake,
      date: viewSlate?.displayDate || getClientLocalIsoDate(),
      dateIso: viewSlate?.date,
    };
  }, [selectedLegs, stake, viewSlate]);

  /** True when this exact ticket already sits in the archive. */
  const isCurrentTicketSaved = useMemo(
    () =>
      currentTicketIdentity !== null &&
      findDuplicateTicket(savedTickets, currentTicketIdentity) !== undefined,
    [savedTickets, currentTicketIdentity]
  );

  /** Resolves true only after the slip is actually persisted (or stored locally). */
  const handleSaveTicket = async (ticketStake: number): Promise<boolean> => {
    if (selectedLegs.length === 0) return false;

    // Never save a slip containing a match that has already started: the
    // price is no longer available and the settlement would be meaningless.
    const hasStartedLeg = selectedLegs.some((leg) => {
      const fixture = viewSlate?.fixtures.find((entry) => entry.id === leg.fixtureId);
      return fixture ? !isPreMatchFixture(fixture) : false;
    });
    if (hasStartedLeg) return false;

    const totalOdds = calculateTotalOdds(selectedLegs);
    const savedAiFilters: AiDeskTicketFilters | null =
      slipOrigin === 'ai-desk' ? aiFilters : null;
    const savedBuilderFilters: BuilderSlipFilters | null =
      slipOrigin === 'slate' ? builderFilters : null;
    const ticket: SavedTicket = {
      id: `slip-${Date.now()}`,
      name: ticketName({
        origin: slipOrigin,
        legCount: selectedLegs.length,
        strategy,
        totalOdds,
        suggestedName: slipName,
      }),
      createdAt: new Date().toISOString(),
      date: viewSlate?.displayDate || getClientLocalIsoDate(),
      dateIso: viewSlate?.date,
      stake: ticketStake,
      totalOdds,
      legs: selectedLegs,
      ...(marketTier ? { marketTier } : {}),
      ...(savedAiFilters ? { aiFilters: savedAiFilters } : {}),
      ...(savedBuilderFilters ? { builderFilters: savedBuilderFilters } : {}),
    };

    // Same selections, matchday and stake: the bet is already archived, so
    // appending again would only duplicate the slip and double-count it in
    // the slip analytics. Resolving true keeps the caller's "saved" feedback
    // honest — it is saved, just not twice.
    if (findDuplicateTicket(savedTickets, ticket)) return true;

    setSavedTickets((prev) => [ticket, ...prev]);
    return true;
  };

  const handleLoadTicket = (ticket: SavedTicket) => {
    const loadedOrigin = originFromTicketName(ticket.name) ?? 'slate';
    const loadedBuilderFilters =
      loadedOrigin === 'slate' ? ticket.builderFilters ?? null : null;
    setSlipOriginState(loadedOrigin);
    setSlipName(
      loadedOrigin === 'ai-desk' ||
        (loadedOrigin === 'slate' && loadedBuilderFilters !== null)
        ? ticket.name
        : null
    );
    setAiFilters(
      loadedOrigin === 'ai-desk' ? ticket.aiFilters ?? null : null
    );
    setBuilderFilters(loadedBuilderFilters);
    setStake(ticket.stake);
    setSelectedLegs(ticket.legs);
    setBoostState('idle');

    // Restore the saved ticket's disclosure mode so a market-priced ticket keeps
    // its honest margin verdict after reload, and a legacy slip is not
    // mislabeled as a tier pick while market mode happens to be selected.
    const ticketMarketTier = loadedBuilderFilters
      ? loadedBuilderFilters.marketTier
      : isMarketTicketTierId(ticket.marketTier)
        ? ticket.marketTier
        : null;
    const ticketShape = ticketMarketTier
      ? TICKET_SHAPES.find((shape) => shape.marketTier === ticketMarketTier) ??
        null
      : null;
    setMarketTier(ticketMarketTier);
    if (loadedBuilderFilters) {
      setStrategy(loadedBuilderFilters.strategy);
      setMinOdds(loadedBuilderFilters.minOdds);
    } else if (ticketShape) {
      setStrategy(ticketShape.strategy);
      setMinOdds(ticketShape.targetOdds);
    }
    if (ticketShape?.maxLegs !== undefined) {
      setMaxLegs(ticketShape.maxLegs);
    }

    const targetDate = ticketDateIso(ticket);
    // A slip with no readable date has no matchday to move the board to, so
    // it loads against the board exactly as it stands.
    const hasMatchday = targetDate !== UNKNOWN_TICKET_MATCHDAY;

    if (!hasMatchday || viewSlate?.date === targetDate) {
      pendingLoadedTicketRef.current = null;
    } else {
      // The slip owns another matchday. Take the board there and hold these
      // legs until its slate lands, so the rebuild cannot swap them for that
      // slate's own picks and saving cannot stamp today's date on them.
      pendingLoadedTicketRef.current = ticket;
      if (selectedDate !== targetDate) setSelectedDate(targetDate);
      fetchSlateForDate(
        targetDate,
        loadedBuilderFilters?.strategy ?? ticketShape?.strategy ?? strategy,
        loadedBuilderFilters?.minOdds ?? ticketShape?.targetOdds ?? minOdds,
        ticketShape?.maxLegs ?? maxLegs,
        false,
        false,
        ticketMarketTier
      );
    }

    navigate('slate');
    selectSection('ticket');
  };

  const handleDeleteTicket = (ticketId: string) => {
    setSavedTickets((prev) => prev.filter((t) => t.id !== ticketId));
  };

  /** The archive-sync effect writes the changed slip back to its own key. */
  const handleUpdateTicketStake = (ticketId: string, stake: number) => {
    setSavedTickets((prev) =>
      prev.map((ticket) => {
        if (ticket.id !== ticketId || ticket.stake === stake) return ticket;
        return { ...ticket, stake, updatedAt: new Date().toISOString() };
      })
    );
  };

  /** Merge an imported backup into the local archive without dropping local slips. */
  const handleImportTickets = useCallback(
    (incoming: SavedTicket[]): TicketMergeResult => {
      const merged = mergeTicketArchives(savedTicketsRef.current, incoming);
      if (merged.added > 0 || merged.updated > 0) {
        savedTicketsRef.current = merged.tickets;
        setSavedTickets(merged.tickets);
      }
      return merged;
    },
    []
  );

  /**
   * Pulls fresh status/score for the fixtures behind saved tickets, then folds
   * them into the local snapshots so settled tickets stay settled after reload.
   */
  const handleRefreshSavedResults = useCallback(
    async (fixtureIds: string[], forceRefresh = false): Promise<Fixture[]> => {
      if (fixtureIds.length === 0) return [];

      const data = await apiFetch<{ fixtures: Fixture[] }>(
        '/api/fixtures/results',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ fixtureIds, forceRefresh }),
        }
      );

      const refreshed: Fixture[] = Array.isArray(data?.fixtures)
        ? data.fixtures
        : [];
      if (refreshed.length > 0) {
        setFixtureSnapshots((prev) =>
          mergeFixturesIntoSnapshots(
            prev,
            refreshed,
            savedTicketDatesRef.current
          )
        );
      }
      return refreshed;
    },
    []
  );

  /**
   * Keep the matchday on screen current without a manual refresh. Only the
   * in-play and score-less fixtures are asked about, and only status/score are
   * merged back — the archived prices and picks on the board stay frozen.
   */
  useEffect(() => {
    if (!viewSlate || activeTab !== 'slate' || typeof window === 'undefined') {
      return;
    }
    const dateIso = viewSlate.date;
    let cancelled = false;
    let inFlight = false;

    const tick = async () => {
      if (cancelled || inFlight) return;
      if (document.visibilityState !== 'visible') return;

      const nowMs = Date.now();
      const ids = viewSlate.fixtures
        .filter((fixture) => {
          if (
            fixture.status === 'Live' ||
            fixture.awaitingResult ||
            fixture.status === 'Finished'
          ) {
            // A Finished fixture stays here only until its score is published.
            return (
              fixture.status !== 'Finished' ||
              typeof fixture.score?.home !== 'number' ||
              typeof fixture.score?.away !== 'number'
            );
          }
          return (
            fixture.status === 'Scheduled' &&
            typeof fixture.kickoffTimestamp === 'number' &&
            fixture.kickoffTimestamp <= nowMs
          );
        })
        .map((fixture) => fixture.id)
        .filter((id) => /^\d+$/.test(id));
      if (ids.length === 0) return;

      inFlight = true;
      try {
        const refreshed = await handleRefreshSavedResults(ids);
        if (cancelled || refreshed.length === 0) return;
        setSlate((current) => {
          if (!current || current.date !== dateIso) return current;
          const merged = overlayResults(current.fixtures, refreshed);
          const changed = current.fixtures.some((fixture, index) =>
            hasChangedResult(fixture, merged[index])
          );
          if (!changed) return current;
          return { ...current, fixtures: merged };
        });
      } catch {
        // Best-effort: the saved-slip and analytics views have their own retries.
      } finally {
        inFlight = false;
      }
    };

    const interval = window.setInterval(() => void tick(), 60_000);
    const onVisibility = () => {
      if (document.visibilityState === 'visible') void tick();
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      cancelled = true;
      window.clearInterval(interval);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [viewSlate, activeTab, handleRefreshSavedResults]);

  /**
   * Reads the archived board for a saved leg's matchday. Read-only: the
   * archive keeps the prices, rationales, form, and model snapshot the slip
   * was actually built from.
   */
  const handleLoadMatchDetails = useCallback(
    async (dateIso: string, fixtureIds: string[]): Promise<MatchDetailResponse> => {
      if (!dateIso || fixtureIds.length === 0) {
        return { dateIso, capturedAt: null, fixtures: [], packages: [] };
      }

      const data = await apiFetch<MatchDetailResponse>(
        '/api/fixtures/detail',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ dateIso, fixtureIds }),
        }
      );

      return {
        dateIso: data?.dateIso ?? dateIso,
        capturedAt: data?.capturedAt ?? null,
        fixtures: Array.isArray(data?.fixtures) ? data.fixtures : [],
        packages: Array.isArray(data?.packages) ? data.packages : [],
      };
    },
    []
  );

  const allSources = [
    ...(viewSlate?.sources ?? []),
    ...extraSources.filter(
      (es) => !(viewSlate?.sources ?? []).some((s) => s.uri === es.uri)
    ),
  ];

  // Derived from current state, never from the last server payload, so the
  // Curated Acca heading always matches the strategy actually applied to the legs.
  const strategyCopy = marketTier
    ? describeMarketTicketTier(marketTier)
    : describeStrategy(strategy, minOdds);

  // Outer page gutters are centralized in src/index.css (`--page-gutter*`,
  // `--page-menu-width*` and `--page-menu-gap*`). Tune them there to resize
  // the whole layout.
  const contentInset = 'page-inset-app';

  // Auth (real accounts). Falls back to local profile only when server auth is unavailable.
  const [authUser, setAuthUser] = useState<AuthUser | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [authEnabled, setAuthEnabled] = useState(false);
  const [showPlan, setShowPlan] = useState(false);
  const [billingNotice, setBillingNotice] = useState<string | null>(null);
  const shareToken = typeof window !== 'undefined' && window.location.pathname.startsWith('/share/') ? window.location.pathname.split('/').pop() || null : null;
  const isPublicRecord = typeof window !== 'undefined' && window.location.pathname === '/record';
  const [sharedTicket, setSharedTicket] = useState<any | null>(null);
  const [sharedTicketError, setSharedTicketError] = useState<string | null>(null);
  useEffect(() => {
    if (!shareToken) return;
    const meta = document.createElement('meta');
    meta.name = 'robots';
    meta.content = 'noindex,nofollow';
    document.head.appendChild(meta);
    document.title = 'Shared ticket | QwantEj';
    apiFetch<{ticket:any}>(`/api/tickets/public/${encodeURIComponent(shareToken)}`)
      .then(d => setSharedTicket(d.ticket))
      .catch(e => setSharedTicketError(e instanceof Error ? e.message : 'Ticket not found'));
    return () => { meta.remove(); };
  }, [shareToken]);
  useEffect(() => {
    const p = new URLSearchParams(window.location.search).get('billing');
    if (p === 'success') { setBillingNotice('Payment received. Your plan will update shortly.'); setShowPlan(true); }
    if (p === 'cancel') { setBillingNotice('Checkout canceled. No changes were made.'); setShowPlan(true); }
  }, []);
  useEffect(() => {
    let cancelled = false;
    fetchMe().then((r) => { if (!cancelled) { setAuthUser(r.user); setAuthEnabled(r.authEnabled); setAuthReady(true); } }).catch(() => { if (!cancelled) setAuthReady(true); });
    return () => { cancelled = true; };
  }, []);
  const handleLogin = async (email: string, password: string) => { const u = await apiLogin(email, password); setAuthUser(u); return u; };
  const handleRegister = async (email: string, name: string, password: string) => { const u = await apiRegister(email, name, password); setAuthUser(u); return u; };
  const handleLogout = async () => { await apiLogout(); setAuthUser(null); };

  // When a user signs in, merge local tickets with their server archive.
  useEffect(() => {
    if (authUser) { void syncTicketArchiveToServer(); }
  }, [authUser?.id, syncTicketArchiveToServer]);

  // Role-aware navigation: Free users see Pro destinations as locked, and a
  // direct URL to one gets the same gate instead of the view.
  const role = authUser?.role ?? (authEnabled ? 'free' : LOCAL_PROFILE.role);
  const lockedItem = isTabAccessible(role, activeTab)
    ? undefined
    : findNavItem(activeTab);

  // Research and archive views fetch their own data and can still be useful
  // while the matchday slate is loading or failed. Slate-driven views cannot.
  const slateIndependentTab =
    activeTab === 'analytics' ||
    activeTab === 'ai' ||
    activeTab === 'positive-reads' ||
    activeTab === 'roi-research' ||
    activeTab === 'saved';

  // The desk has three working pages: Fixtures, Picks and Ticket. Legacy
  // Legacy section links (dashboard/board/picks/ticket aliases) are mapped
  // analysis-strategy) land on the page that replaced them.
  const slateSection: SlateDeskSection =
    activeSection === 'picks' ||
    activeSection === 'pick-shortlist' ||
    activeSection === 'analysis-strategy'
      ? 'picks'
      : activeSection === 'ticket' || activeSection === 'accumulator-ticket'
        ? 'ticket'
        : 'fixtures';
  const showGlobalSlateState =
    !lockedItem && !viewSlate && (isLoading || Boolean(errorMessage));
  const blockSlateDependentTab = showGlobalSlateState && !slateIndependentTab;

  if (isPublicRecord) {
    return (
      <ThemeProvider>
        <PublicTrackRecord />
      </ThemeProvider>
    );
  }

  if (shareToken) {
    return (
      <ThemeProvider>
        <div className="min-h-screen bg-slate-50 text-slate-900 p-6">
          <div className="mx-auto max-w-3xl rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="text-xs font-bold uppercase tracking-wide text-emerald-800">QwantEj</p>
                <h1 className="mt-2 text-2xl font-bold text-slate-900">Shared ticket recap</h1>
                <p className="mt-1 text-sm text-slate-600">Read-only recap. Verify live odds before betting.</p>
              </div>
              <span className="rounded-full border border-amber-200 bg-amber-50 px-2.5 py-1 text-[11px] font-semibold text-amber-800">Snapshot</span>
            </div>
            {sharedTicketError && <div className="mt-4 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">{sharedTicketError}</div>}
            {!sharedTicket && !sharedTicketError && <p className="mt-4 text-sm text-slate-500">Loading ticket…</p>}
            {sharedTicket && (
              <div className="mt-4 space-y-4">
                <div className="grid gap-2 sm:grid-cols-3 text-sm">
                  <div className="rounded-lg bg-slate-50 px-3 py-2"><p className="text-slate-500">Ticket</p><p className="font-semibold text-slate-900">{sharedTicket.name || 'Ticket'}</p></div>
                  <div className="rounded-lg bg-slate-50 px-3 py-2"><p className="text-slate-500">Total odds</p><p className="font-semibold text-slate-900">{Number(sharedTicket.totalOdds || 0).toFixed(2)}</p></div>
                  <div className="rounded-lg bg-slate-50 px-3 py-2"><p className="text-slate-500">Stake</p><p className="font-semibold text-slate-900">{Number(sharedTicket.stake || 0).toFixed(2)}</p></div>
                </div>
                <ul className="divide-y divide-slate-100 rounded-xl border border-slate-200">
                  {(sharedTicket.legs || []).map((leg:any, i:number) => (
                    <li key={i} className="px-3 py-3 text-sm flex items-start justify-between gap-3">
                      <div>
                        <p className="font-medium text-slate-900">{leg.homeTeam} vs {leg.awayTeam}</p>
                        <p className="text-slate-600">{leg.marketLabel}{leg.matchDate ? ` · ${leg.matchDate}` : ''}{leg.kickoffTime ? ` ${leg.kickoffTime}` : ''}</p>
                      </div>
                      <div className="text-right">
                        <p className="font-mono font-semibold text-slate-900">{Number(leg.odds || 0).toFixed(2)}</p>
                        {typeof leg.fairProbability === 'number' && <p className="text-xs text-slate-500">fair {leg.fairProbability.toFixed(1)}%</p>}
                      </div>
                    </li>
                  ))}
                </ul>
                <p className="text-xs text-slate-500">18+ only. Bet responsibly. Prices are snapshots and may have changed.</p>
              </div>
            )}
          </div>
        </div>
      </ThemeProvider>
    );
  }

  return (
    <ThemeProvider>
    <OddsFormatProvider>
    <MatchDetailProvider
      onLoadMatchDetails={handleLoadMatchDetails}
      fallbackDateIso={selectedDate}
      selectedLegs={selectedLegs}
      onToggleMarket={handleToggleMarket}
      onOpenTicket={() => {
        navigate('slate');
        selectSection('ticket');
      }}
      canTicketFixture={(fixture) =>
        viewSlate?.fixtures.some((entry) => entry.id === fixture.id) ?? false
      }
    >
    <div className="min-h-screen flex flex-col bg-slate-50 text-slate-900">
      <a href="#main-content" className="skip-link">
        Skip to main content
      </a>
      <TopBar
        onSelectTab={navigate}
        onRefresh={() =>
          fetchSlateForDate(
            selectedDate,
            strategy,
            minOdds,
            maxLegs,
            true,
            false,
            marketTier
          )
        }
        isLoading={isLoading}
        onToggleMenu={() => setMenuOpen((open) => !open)}
        isMenuOpen={menuOpen}
      />

      <SideMenu
        activeTab={activeTab}
        role={role}
        onSelectTab={navigate}
        savedCount={savedTickets.length}
        ticketLegCount={isCurrentTicketSaved ? 0 : selectedLegs.length}
        open={menuOpen}
        onClose={() => setMenuOpen(false)}
        onOpenMenu={() => setMenuOpen(true)}
      />

      {/* Universal Matchday Date Bar across all views */}
      <div className="sticky top-16 z-30 bg-white border-b border-slate-200 sm:ml-[var(--page-menu-width)] lg:ml-[var(--page-menu-width-lg)]">
        <div className="page-inset-guest py-2.5 flex flex-col gap-2 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex min-w-0 items-center gap-2 overflow-hidden text-sm text-slate-600">
            <span className="shrink-0 font-semibold text-slate-900">
              Matchday
            </span>
            <span aria-hidden="true" className="shrink-0 text-slate-300">
              ·
            </span>
            <span className="truncate font-mono text-slate-700 tabular-nums">
              {viewSlate?.displayDate || selectedDate}
            </span>
            <span
              aria-hidden="true"
              className="hidden shrink-0 text-slate-300 lg:inline"
            >
              ·
            </span>
            <span className="hidden truncate lg:inline">
              {viewSlate?.timezoneLabel || 'CAT (GMT+2) Kickoff Times'}
            </span>
          </div>

          <DateNavigator
            selectedDate={selectedDate}
            todayDate={todayDate}
            onChangeDate={handleChangeDate}
          />
        </div>
      </div>

      <main id="main-content" className={`flex-1 w-full flex flex-col ${contentInset} py-6 sm:py-8 max-sm:pb-24`}>
        {authReady && authEnabled && authUser && (
          <div className="mb-4 space-y-3">
            <div className="flex flex-wrap items-center justify-end gap-3 text-sm text-slate-600">
              <span>Signed in as <span className="font-semibold text-slate-900">{authUser.email}</span> ({authUser.role})</span>
              <button type="button" onClick={() => setShowPlan((v)=>!v)} className="font-semibold text-emerald-800 underline cursor-pointer">{showPlan ? 'Hide plan' : 'Plan & billing'}</button>
              <button type="button" onClick={() => void handleLogout()} className="font-semibold text-slate-700 underline cursor-pointer">Sign out</button>
            </div>
            {billingNotice && <p className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-900">{billingNotice}</p>}
            {showPlan && <div className="space-y-3"><div className="grid gap-3 lg:grid-cols-2"><BillingPanel /><ChangePasswordPanel /></div><AlertsPanel /></div>}
          </div>
        )}
        {authReady && authEnabled && !authUser ? (
          <AuthPanel onLogin={handleLogin} onRegister={handleRegister} />
        ) : (
        <Suspense fallback={<LoadingState label="Loading view…" count={5} />}>
          {lockedItem && (
            <section
              aria-label="Pro feature"
              className="mx-auto max-w-2xl space-y-4 rounded-xl border border-amber-200 bg-amber-50 p-6"
            >
              <div className="text-center">
                <span className="inline-block rounded bg-amber-100 px-2 py-0.5 text-xs font-semibold uppercase tracking-wide text-amber-800">
                  Pro feature
                </span>
                <h1 className="mt-3 text-xl font-semibold text-slate-900">
                  {lockedItem.label} is part of Pro
                </h1>
                <p className="mt-2 text-sm text-slate-600">
                  {lockedItem.description}
                </p>
              </div>
              <BillingPanel />
              <div className="text-center">
                <button
                  type="button"
                  onClick={() => navigate('slate')}
                  className="inline-flex items-center rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-semibold text-slate-700 transition-colors hover:bg-slate-50 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-700"
                >
                  Back to Matchday Slate
                </button>
              </div>
            </section>
          )}
          {/* One global surface before tab dispatch: no matchday slate means
              no view may silently show fixtures from the previous date. */}
          {showGlobalSlateState &&
            (slateIndependentTab ? (
              <div
                role={errorMessage ? 'alert' : 'status'}
                className="mb-6 flex items-center justify-between gap-3 rounded-xl border border-amber-200 bg-amber-50 p-3.5 text-sm text-amber-900"
              >
                <div className="flex items-center gap-2">
                  <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>
                    {errorMessage
                      ? `Fixtures for ${selectedDate} could not be loaded: ${errorMessage}`
                      : `Loading fixtures for ${selectedDate}…`}
                  </span>
                </div>
                {errorMessage && (
                  <button
                    type="button"
                    onClick={() =>
                      fetchSlateForDate(
                        selectedDate,
                        strategy,
                        minOdds,
                        maxLegs,
                        true,
                        false,
                        marketTier
                      )
                    }
                    className="whitespace-nowrap font-semibold underline cursor-pointer"
                  >
                    Retry
                  </button>
                )}
              </div>
            ) : isLoading ? (
              <div className="space-y-4">
                <div className="h-8 w-72 max-w-full bg-slate-200 rounded-md animate-pulse" />
                <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
                  {[1, 2, 3, 4, 5].map((i) => (
                    <div
                      key={i}
                      className="py-4 border-b last:border-b-0 border-slate-100 space-y-2.5"
                    >
                      <div className="h-3 w-48 max-w-full bg-slate-200 rounded animate-pulse" />
                      <div className="h-5 w-64 max-w-full bg-slate-200 rounded animate-pulse" />
                      <div className="grid grid-cols-3 sm:grid-cols-5 gap-2 pt-1">
                        {[1, 2, 3, 4, 5].map((m) => (
                          <div
                            key={m}
                            className="h-14 bg-slate-100 rounded-lg animate-pulse"
                          />
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            ) : (
              <ErrorState
                className="max-w-xl mx-auto"
                title={`Could not load fixtures for ${selectedDate}`}
                description={
                  <>
                    {errorMessage}
                    <span className="mt-3 flex justify-center">
                      <DatePickerControl
                        value={selectedDate}
                        onChange={handleChangeDate}
                        label="Pick another date"
                        variant="field"
                      />
                    </span>
                  </>
                }
                onRetry={() =>
                  fetchSlateForDate(
                    selectedDate,
                    strategy,
                    minOdds,
                    maxLegs,
                    true,
                    false,
                    marketTier
                  )
                }
                retryLabel="Retry Loading Slate"
              />
            ))}
          {!lockedItem && !blockSlateDependentTab && (
            <>
              {viewSlate && errorMessage && (
                <div
                  role="alert"
                  className="mb-6 flex items-center justify-between gap-3 p-3.5 bg-red-50 border border-red-200 rounded-xl text-sm text-red-700"
                >
                  <div className="flex items-center gap-2">
                    <AlertCircle className="w-4 h-4 shrink-0" aria-hidden="true" />
                    <span>{errorMessage}</span>
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      fetchSlateForDate(
                        selectedDate,
                        strategy,
                        minOdds,
                        maxLegs,
                        true,
                        false,
                        marketTier
                      )
                    }
                    className="font-semibold underline whitespace-nowrap cursor-pointer"
                  >
                    Retry
                  </button>
                </div>
              )}
              {activeTab === 'analytics' ? (
          <AnalyticsView
            strategy={strategy}
            strategyName={strategyCopy.title}
            minOdds={minOdds}
            maxLegs={maxLegs}
            sources={allSources}
            displayDate={viewSlate?.displayDate ?? selectedDate}
            cachedAt={viewSlate?.cachedAt ?? ''}
            activeSection={activeSection}
            onSectionChange={selectSection}
            onGoToSlate={() => navigate('slate')}
            selectedDate={selectedDate}
            todayDate={todayDate}
            slateRefreshKey={slateRefreshKey}
          />
        ) : activeTab === 'ai' ? (
          <AiView
            selectedDate={selectedDate}
            displayDate={viewSlate?.displayDate || selectedDate}
            strategy={strategy}
            minOdds={minOdds}
            maxLegs={maxLegs}
            canApplyTicket={Boolean(viewSlate)}
            onGoToSlate={() => navigate('slate')}
            onGoToSaved={() => {
              selectSection('performance');
              navigate('saved');
            }}
            onApplyTicket={handleApplyAiTicket}
          />
        ) : activeTab === 'positive-reads' || activeTab === 'roi-research' ? (
          <RoiResearchView
            strategy={strategy}
            selectedDate={selectedDate}
            displayDate={viewSlate?.displayDate || selectedDate}
            todayDate={todayDate}
            refreshKey={slateRefreshKey}
            activeSection={activeSection ?? (activeTab === 'positive-reads' ? 'today' : 'overview')}
            onSectionChange={selectSection}
            onGoToSlate={() => navigate('slate')}
            onAddPicks={handleAddPositiveReadPicks}
            onOpenTicket={() => navigate('acca')}
            showResearchTabs={activeTab === 'roi-research'}
            onOpenResearch={() => {
              navigate('analytics');
              selectSection('research');
            }}
          />
        ) : activeTab === 'formula-research' ? (
          <FormulaResearchView selectedDate={selectedDate} />
        ) : activeTab === 'saved' ? (
          <SavedSlipsView
            savedTickets={savedTickets}
            fixtures={viewSlate?.fixtures ?? []}
            fixtureSnapshots={fixtureSnapshots}
            todayDate={todayDate}
            selectedDate={selectedDate}
            hasCurrentTicket={selectedLegs.length > 0}
            activeSection={activeSection}
            storageWarning={ticketStorageWarning}
            serverSync={ticketServerSync}
            onSectionChange={selectSection}
            onLoadTicket={handleLoadTicket}
            onDeleteTicket={handleDeleteTicket}
            onUpdateTicketStake={handleUpdateTicketStake}
            onImportTickets={handleImportTickets}
            onSyncToServer={syncTicketArchiveToServer}
            onGoToSlate={() => navigate('slate')}
            onRefreshResults={handleRefreshSavedResults}
            onLoadMatchDetails={handleLoadMatchDetails}
          />
        ) : viewSlate ? (
          <>
            {activeTab === 'slate' && (
              <MatchdayDesk
                slate={viewSlate}
                strategy={strategy}
                filters={filters}
                onFiltersChange={handleFiltersChange}
                activeSection={slateSection}
                onSectionChange={selectSection}
                slateHeaderProps={{
                  selectedDate,
                  todayDate,
                  dataProvider: viewSlate.dataProvider || 'API-Football Pro',
                  slateSource: viewSlate.slateSource,
                  capturedAt: viewSlate.capturedAt,
                  isFetchingDate: isLoading,
                  isRecapturing,
                  onRecapturePrices: handleRecapturePrices,
                }}
                selectedLegs={selectedLegs}
                onToggleMarket={handleToggleMarket}
                onClearLegs={handleClearLegs}
                onOpenAnalytics={() => {
                  navigate('analytics');
                  selectSection('settled');
                }}
                boardView={
                  <section aria-label="Matchday board" className="w-full min-w-0">
                    <FixtureBoard
                      fixtures={viewSlate.fixtures}
                      selectedDate={selectedDate}
                      todayDate={todayDate}
                      dataProvider={viewSlate.dataProvider || 'API-Football Pro'}
                      slateSource={viewSlate.slateSource}
                      capturedAt={viewSlate.capturedAt}
                      isFetchingDate={isLoading}
                      isRecapturing={isRecapturing}
                      onRecapturePrices={handleRecapturePrices}
                      selectedLegs={selectedLegs}
                      strategy={strategy}
                      frameworkSlate={viewSlate.framework}
                      refereeSummaries={viewSlate.refereeSummaries}
                      onToggleMarket={handleToggleMarket}
                      deepAnalyses={deepAnalyses}
                      analyzingIds={analyzingIds}
                      analysisErrors={analysisErrors}
                      onRequestDeepAnalysis={handleRequestDeepAnalysis}
                      filters={filters}
                      onFiltersChange={handleFiltersChange}
                      activePreset={filterPreset}
                      onPresetChange={(id) =>
                        applyFilterPreset(id === 'custom' ? 'default' : id)
                      }
                    />
                  </section>
                }
                shortlistView={
                  <PickGuideView
                    fixtures={viewSlate.fixtures}
                    strategy={strategy}
                    slateGuard={viewSlate.ticketGuard}
                    onGoToSlate={() => selectSection('fixtures')}
                    onApplyLegs={handleApplyPickGuideLegs}
                  />
                }
                ticketView={
                  <AccaTicketSlip
                    legs={selectedLegs}
                    fixtures={viewSlate.fixtures}
                    minOdds={minOdds}
                    strategy={strategy}
                    marketTier={marketTier}
                    slipName={slipName}
                    displayDate={viewSlate.displayDate}
                    framework={viewSlate.framework}
                    stake={stake}
                    onChangeStake={setStake}
                    onApplyShape={handleApplyShape}
                    onRemoveLeg={handleRemoveLeg}
                    onToggleLock={handleToggleLock}
                    onAutoCompleteToTarget={handleAutoCompleteToTarget}
                    onRebuildUnlocked={handleRebuildUnlocked}
                    onResetRecommended={handleResetRecommended}
                    onClearAll={handleClearLegs}
                    onSaveTicket={handleSaveTicket}
                    isTicketSaved={isCurrentTicketSaved}
                    storageWarning={ticketStorageWarning}
                    boostState={boostState}
                    onResearchBoost={handleResearchBoost}
                  />
                }
              />
            )}

            {activeTab === 'acca' && (
              <CuratedAccaView
                strategyName={strategyCopy.title}
                strategySummary={strategyCopy.summary}
                displayDate={viewSlate.displayDate}
                isFetchingDate={isLoading}
                legs={selectedLegs}
                fixtures={viewSlate.fixtures}
                framework={viewSlate.framework}
                marketTier={marketTier}
                minOdds={minOdds}
                stake={stake}
                slipName={slipName}
                onGoToSlate={() => navigate('slate')}
                onOpenArchive={() => navigate('saved')}
                onSaveTicket={handleSaveTicket}
                onAutoComplete={handleAutoCompleteToTarget}
                onRemoveLeg={handleRemoveLeg}
                onClearAll={handleClearLegs}
                isTicketSaved={isCurrentTicketSaved}
                storageWarning={ticketStorageWarning}
              />
            )}

            </>
          ) : null}
            </>
          )}
        </Suspense>
        )}
      </main>

            <footer className="border-t border-slate-200 bg-white mt-12 max-sm:pb-20">
        <div className={`${contentInset} py-4 flex flex-col sm:flex-row items-center justify-between gap-3 text-sm text-slate-500`}>
          <span>QwantEj · Built on evidence, not hunches.</span>
          <div className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1">
            <span>18+ only · Bet responsibly · Verify odds and kickoff times with your sportsbook.</span>
            <button
              type="button"
              onClick={() => { navigate('analytics'); selectSection('methodology'); }}
              className="font-semibold text-emerald-800 underline underline-offset-2 hover:text-emerald-900 cursor-pointer"
            >
              Methodology &amp; safety
            </button>
            <a
              href="/record"
              className="font-semibold text-emerald-800 underline underline-offset-2 hover:text-emerald-900 cursor-pointer"
            >
              Track record
            </a>
          </div>
        </div>
      </footer>
    </div>
    </MatchDetailProvider>
    </OddsFormatProvider>
    </ThemeProvider>
  );
}
