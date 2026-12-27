import { useCallback, useMemo, useRef, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import type { AccaLeg, Fixture, SavedTicket } from '../types/fixtures.ts';
import type {
  MatchDetailPackage,
  MatchDetailResponse,
} from '../types/matchDetail.ts';
import { formatTicketForCopy } from '../utils/accaMath.ts';
import {
  resolveSettlementPool,
  type FixtureSnapshots,
} from '../utils/fixtureSnapshots.ts';
import {
  fmtCount,
  fmtPercent,
  fmtSignedPercent,
} from '../utils/format.ts';
import { groupTicketsByDate, ticketDateIso } from '../utils/savedTicketGroups.ts';
import { buildSlipActivityData } from '../utils/slipActivity.ts';
import { SavedPerformanceView } from './SavedPerformanceView.tsx';
import { SavedMatchDetailDialog } from './SavedMatchDetailDialog.tsx';
import { ShadowLedgerPanel } from './ShadowLedgerPanel.tsx';
import { SlipDateGroups } from './tickets/SlipDateGroups.tsx';
import { usePendingResultRefresh } from './tickets/usePendingResultRefresh.ts';
import { DataStatus } from './ui/DataStatus.tsx';
import { useDateGroupExpansion } from './ui/DateGroups.tsx';
import { PageHeader } from './ui/PageHeader.tsx';
import { EmptyState, ErrorState, InlineLoading } from './ui/States.tsx';
import { TabNav } from './ui/TabNav.tsx';

const SAVED_SECTIONS = [
  { id: 'slips', label: 'Slips' },
  { id: 'performance', label: 'Performance' },
] as const;

type SavedSectionId = (typeof SAVED_SECTIONS)[number]['id'];

/** Unknown or stale deep links land on the slip archive. */
function resolveSavedSection(value: string | undefined): SavedSectionId {
  return value === 'performance' ? 'performance' : 'slips';
}

interface SavedSlipsViewProps {
  savedTickets: SavedTicket[];
  fixtures: Fixture[];
  fixtureSnapshots: FixtureSnapshots;
  /** CAT calendar date, used for "Today"/"Yesterday" labels. */
  todayDate: string;
  /** Matchday selected in the date bar, whose group opens by default. */
  selectedDate: string;
  /** Whether loading a saved ticket would replace picks already in the builder. */
  hasCurrentTicket: boolean;
  /** Deep-linkable page selected in the Slips/Performance tab strip. */
  activeSection?: string;
  onSectionChange: (id: string) => void;
  onLoadTicket: (ticket: SavedTicket) => void;
  onDeleteTicket: (ticketId: string) => void;
  onUpdateTicketStake: (ticketId: string, stake: number) => void;
  onGoToSlate: () => void;
  onRefreshResults: (
    fixtureIds: string[],
    forceRefresh?: boolean
  ) => Promise<Fixture[]>;
  /** Reads the archived matchday board for one or more fixtures. */
  onLoadMatchDetails: (
    dateIso: string,
    fixtureIds: string[]
  ) => Promise<MatchDetailResponse>;
}

const RESULT_REQUEST_BATCH = 20;

export function SavedSlipsView({
  savedTickets,
  fixtures,
  fixtureSnapshots,
  todayDate,
  selectedDate,
  hasCurrentTicket,
  activeSection,
  onSectionChange,
  onLoadTicket,
  onDeleteTicket,
  onUpdateTicketStake,
  onGoToSlate,
  onRefreshResults,
  onLoadMatchDetails,
}: SavedSlipsViewProps) {
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const section = resolveSavedSection(activeSection);

  const [selectedMatch, setSelectedMatch] = useState<{
    ticket: SavedTicket;
    legs: AccaLeg[];
  } | null>(null);
  const [matchDetails, setMatchDetails] = useState<Record<string, Fixture>>({});
  const [matchDetailPackages, setMatchDetailPackages] = useState<
    Record<string, MatchDetailPackage>
  >({});
  const [isLoadingMatchDetail, setIsLoadingMatchDetail] = useState(false);
  const [matchDetailError, setMatchDetailError] = useState<string | null>(null);
  const matchDetailRequestRef = useRef(0);

  // Personal activity projection, shared with the Performance section so both
  // surfaces report identical settlement and performance numbers.
  const activity = useMemo(
    () => buildSlipActivityData(savedTickets, fixtures, fixtureSnapshots),
    [savedTickets, fixtures, fixtureSnapshots]
  );
  const { settlements, analytics } = activity;

  const groups = useMemo(() => groupTicketsByDate(savedTickets), [savedTickets]);
  const expansion = useDateGroupExpansion(groups, selectedDate);

  // One shared loop drives the automatic pass, the visible poll and the manual
  // button, so a finished match settles without the user reopening its matchday.
  const {
    pendingFixtureIds,
    isRefreshing,
    refreshError,
    refreshPending,
    clearError,
  } = usePendingResultRefresh({
    tickets: savedTickets,
    settlements,
    onRefreshResults,
    batchSize: RESULT_REQUEST_BATCH,
    pollIntervalMs: 60_000,
  });

  const toggleAllGroups = () => expansion.setAll(!expansion.allExpanded);

  const handleCopy = async (ticket: SavedTicket) => {
    try {
      const pool = resolveSettlementPool(ticket, fixtureSnapshots, fixtures);
      await navigator.clipboard.writeText(
        formatTicketForCopy(ticket.legs, ticket.stake, ticket.date, pool)
      );
      setCopiedId(ticket.id);
      setTimeout(() => setCopiedId(null), 2000);
    } catch {
      // Ignore clipboard error
    }
  };

  const handleSelectMatch = async (ticket: SavedTicket, legs: AccaLeg[]) => {
    const fixtureId = legs[0].fixtureId;
    setSelectedMatch({ ticket, legs });
    setMatchDetailError(null);

    if (matchDetails[fixtureId]) {
      setIsLoadingMatchDetail(false);
      return;
    }

    const pool = settlements.get(ticket.id)?.pool ?? [];
    const fixture = pool.find((entry) => entry.id === fixtureId);
    const dateIso =
      fixture?.matchDateIso || ticket.dateIso || ticketDateIso(ticket);
    const requestId = ++matchDetailRequestRef.current;
    setIsLoadingMatchDetail(true);

    try {
      const response = await onLoadMatchDetails(dateIso, [fixtureId]);
      if (requestId !== matchDetailRequestRef.current) return;

      const detail = response.fixtures.find((entry) => entry.id === fixtureId);
      if (detail) {
        setMatchDetails((prev) => ({ ...prev, [detail.id]: detail }));
      }
      const detailPackage = response.packages.find(
        (entry) => entry.fixtureId === fixtureId
      );
      if (detailPackage) {
        setMatchDetailPackages((prev) => ({
          ...prev,
          [detailPackage.fixtureId]: detailPackage,
        }));
      }
      if (!detail) {
        setMatchDetailError(
          'No archived board is stored for this matchday — showing the saved picks and result only.'
        );
      }
    } catch (error) {
      if (requestId !== matchDetailRequestRef.current) return;
      setMatchDetailError(
        error instanceof Error
          ? error.message
          : 'Could not load the archived matchday.'
      );
    } finally {
      if (requestId === matchDetailRequestRef.current) {
        setIsLoadingMatchDetail(false);
      }
    }
  };

  const closeMatchDetail = useCallback(() => {
    matchDetailRequestRef.current += 1;
    setSelectedMatch(null);
    setMatchDetailError(null);
    setIsLoadingMatchDetail(false);
  }, []);

  const selectedSettlementFixture = selectedMatch
    ? (settlements
        .get(selectedMatch.ticket.id)
        ?.pool.find(
          (fixture) => fixture.id === selectedMatch.legs[0].fixtureId
        ) ?? null)
    : null;

  const handleManualRefresh = async () => {
    if (isRefreshing || pendingFixtureIds.length === 0) return;
    clearError();
    await refreshPending();
  };

  return (
    <section aria-label="Saved Accumulator Slips" className="flex flex-1 flex-col gap-6">
      <PageHeader
        eyebrow="Ticket Archive & Performance"
        title="My Slips"
        description="Your personal archive of saved slips and their settlement record. Settlements come from captured price snapshots and the live slate."
        scope="personal"
        onBack={onGoToSlate}
      />

      <DataStatus
        source="Saved slip archive"
        mode="Archived price snapshots"
        note={
          <span className="font-mono tabular-nums">
            Matchday {todayDate} ·{' '}
            {fmtCount(Object.keys(fixtureSnapshots).length)} snapshot days
          </span>
        }
      />

      <TabNav
        items={SAVED_SECTIONS}
        activeId={section}
        onSelect={onSectionChange}
        label="Saved pages"
      />

      {section === 'performance' ? (
        <SavedPerformanceView
          savedTickets={savedTickets}
          activity={activity}
          todayDate={todayDate}
          selectedDate={selectedDate}
          onGoToSlate={onGoToSlate}
        />
      ) : savedTickets.length === 0 ? (
        <EmptyState
          title="No saved accumulator slips yet"
          description="Saving a pre-match accumulator stores its legs, odds, stake and captured price snapshot here. Settlements and personal performance are tracked automatically as results arrive."
          action={
            <button
              type="button"
              onClick={onGoToSlate}
              className="px-4 py-2 text-sm font-semibold text-white bg-emerald-700 hover:bg-emerald-800 rounded-lg transition-colors cursor-pointer"
            >
              Build First Slip
            </button>
          }
        />
      ) : (
        <>
          <div
            aria-label="Saved slip status"
            className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-sm"
          >
            <p className="text-slate-600">
              <span className="font-semibold text-slate-900">
                {fmtCount(analytics.total)}
              </span>{' '}
              saved · {fmtCount(analytics.open)} open ·{' '}
              {fmtCount(analytics.decided + analytics.voided)} settled ·{' '}
              {fmtPercent(analytics.hitRate)} hit rate ·{' '}
              <span className="font-semibold text-slate-900">
                {fmtSignedPercent(analytics.roi)}
              </span>{' '}
              ROI
            </p>
            <button
              type="button"
              onClick={() => onSectionChange('performance')}
              className="text-sm font-semibold text-emerald-700 hover:text-emerald-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-700 cursor-pointer"
            >
              Full breakdown in Performance
            </button>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-sm text-slate-500">
              {pendingFixtureIds.length > 0
                ? `${fmtCount(pendingFixtureIds.length)} fixture${
                    pendingFixtureIds.length === 1 ? '' : 's'
                  } not yet final`
                : analytics.live > 0
                  ? `${fmtCount(analytics.live)} slip${
                      analytics.live === 1 ? '' : 's'
                    } in play — all finished matches are settled`
                  : analytics.pending > 0
                    ? 'All finished matches are settled; open slips are waiting on kickoff.'
                    : 'Every match on these slips is settled.'}
            </p>
            <div className="flex flex-wrap items-center gap-2">
              {isRefreshing && <InlineLoading label="Refreshing results…" />}
              {pendingFixtureIds.length > 0 && (
                <button
                  type="button"
                  onClick={handleManualRefresh}
                  disabled={isRefreshing}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-sm font-semibold text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg transition-colors disabled:opacity-60 cursor-pointer"
                >
                  <RefreshCw
                    className={`w-3.5 h-3.5 ${isRefreshing ? 'animate-spin' : ''}`}
                    aria-hidden="true"
                  />
                  <span>{isRefreshing ? 'Refreshing…' : 'Refresh Results'}</span>
                </button>
              )}
              <button
                type="button"
                onClick={toggleAllGroups}
                className="px-3 py-1.5 text-sm font-semibold text-slate-600 hover:text-slate-900 hover:bg-slate-100 rounded-lg transition-colors cursor-pointer"
              >
                {expansion.allExpanded ? 'Collapse all' : 'Expand all'}
              </button>
            </div>
          </div>

          {refreshError && (
            <ErrorState
              title="Could not refresh results"
              description={refreshError}
              onRetry={handleManualRefresh}
            />
          )}

          <SlipDateGroups
            groups={groups}
            todayDate={todayDate}
            settlements={settlements}
            expansion={expansion}
            copiedId={copiedId}
            onCopy={handleCopy}
            onLoad={onLoadTicket}
            onDelete={onDeleteTicket}
            onUpdateStake={onUpdateTicketStake}
            hasCurrentTicket={hasCurrentTicket}
            onSelectMatch={handleSelectMatch}
          />

          <ShadowLedgerPanel className="flex-1" />
        </>
      )}

      {selectedMatch && (
        <SavedMatchDetailDialog
          ticket={selectedMatch.ticket}
          legs={selectedMatch.legs}
          fixture={matchDetails[selectedMatch.legs[0].fixtureId] ?? null}
          detail={matchDetailPackages[selectedMatch.legs[0].fixtureId] ?? null}
          settlementFixture={selectedSettlementFixture}
          isLoading={isLoadingMatchDetail}
          error={matchDetailError}
          onClose={closeMatchDetail}
        />
      )}
    </section>
  );
}
