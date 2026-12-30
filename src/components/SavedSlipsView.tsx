import { useCallback, useMemo, useRef, useState, type ChangeEvent } from 'react';
import { Download, RefreshCw, Upload } from 'lucide-react';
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
import {
  parseTicketBackup,
  serializeTicketBackup,
  ticketBackupFileName,
  type TicketMergeResult,
} from '../utils/ticketBackup.ts';
import type { ServerArchiveSyncState } from '../hooks/useTicketArchiveSync.ts';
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
  { id: 'slips', label: 'Tickets' },
  { id: 'performance', label: 'Performance' },
] as const;

type SavedSectionId = (typeof SAVED_SECTIONS)[number]['id'];

/** Unknown or stale deep links land on the ticket archive. */
function resolveSavedSection(value: string | undefined): SavedSectionId {
  return value === 'performance' ? 'performance' : 'slips';
}

function formatSyncTime(iso: string | null): string | null {
  if (!iso) return null;
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return null;
  return parsed.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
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
  storageWarning?: string | null;
  serverSync: ServerArchiveSyncState;
  onSectionChange: (id: string) => void;
  onLoadTicket: (ticket: SavedTicket) => void;
  onDeleteTicket: (ticketId: string) => void;
  onUpdateTicketStake: (ticketId: string, stake: number) => void;
  /** Merge an imported backup into the live archive; never drops local slips. */
  onImportTickets: (tickets: SavedTicket[]) => TicketMergeResult;
  /** Merge and push the archive with the server mirror on demand. */
  onSyncToServer: () => Promise<void>;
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
  storageWarning = null,
  serverSync,
  onSectionChange,
  onLoadTicket,
  onDeleteTicket,
  onUpdateTicketStake,
  onImportTickets,
  onSyncToServer,
  onGoToSlate,
  onRefreshResults,
  onLoadMatchDetails,
}: SavedSlipsViewProps) {
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [archiveFeedback, setArchiveFeedback] = useState<{
    kind: 'success' | 'error';
    text: string;
  } | null>(null);
  const importInputRef = useRef<HTMLInputElement>(null);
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

  const handleExportTickets = () => {
    try {
      const exportedAt = new Date().toISOString();
      const json = serializeTicketBackup(savedTickets, exportedAt);
      const blob = new Blob([json], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = ticketBackupFileName(exportedAt);
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 0);
      setArchiveFeedback({
        kind: 'success',
        text: `Exported ${savedTickets.length} saved ticket${
          savedTickets.length === 1 ? '' : 's'
        } to ${link.download}.`,
      });
    } catch (error) {
      setArchiveFeedback({
        kind: 'error',
        text:
          error instanceof Error
            ? error.message
            : 'Could not export the saved-ticket backup.',
      });
    }
  };

  const handleImportFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const input = event.currentTarget;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;

    try {
      const parsed = parseTicketBackup(await file.text());
      if (parsed.tickets.length === 0) {
        setArchiveFeedback({
          kind: 'error',
          text: 'That backup file contains no saved tickets.',
        });
        return;
      }

      const result = onImportTickets(parsed.tickets);
      const parts = [
        result.added > 0 ? `${result.added} added` : null,
        result.updated > 0 ? `${result.updated} updated` : null,
        result.skipped > 0
          ? `${result.skipped} duplicate${
              result.skipped === 1 ? '' : 's'
            } skipped`
          : null,
        parsed.rejectedCount > 0
          ? `${parsed.rejectedCount} invalid ignored`
          : null,
      ].filter((part): part is string => part !== null);

      setArchiveFeedback({
        kind: 'success',
        text:
          parts.length > 0
            ? `Import complete: ${parts.join(', ')}.`
            : 'Import complete: nothing changed.',
      });
    } catch (error) {
      setArchiveFeedback({
        kind: 'error',
        text:
          error instanceof Error
            ? error.message
            : 'Could not read that backup file.',
      });
    }
  };

  const handleServerSync = async () => {
    setArchiveFeedback(null);
    try {
      await onSyncToServer();
    } catch {
      // The archive-sync hook records the error in serverSync.
    }
  };

  const syncedAtLabel = formatSyncTime(serverSync.lastSyncedAt);
  const serverStatusText =
    serverSync.status === 'syncing'
      ? 'Server backup: syncing…'
      : serverSync.status === 'synced'
        ? `Server backup: ${fmtCount(serverSync.archivedCount)} ticket${
            serverSync.archivedCount === 1 ? '' : 's'
          } archived${syncedAtLabel ? ` · last synced ${syncedAtLabel}` : ''}.`
        : serverSync.status === 'error'
          ? `Server backup unavailable: ${
              serverSync.message ?? 'could not reach the server.'
            }`
          : 'Server backup: waiting for first sync.';

  return (
    <section aria-label="Saved Tickets" className="flex flex-1 flex-col gap-6">
      <PageHeader
        eyebrow="Ticket Archive & Performance"
        title="Saved Tickets"
        description="Your personal archive of saved tickets and their settlement record. Settlements come from captured price snapshots and the live slate."
        scope="personal"
        onBack={onGoToSlate}
      />

      <DataStatus
        source="Saved ticket archive"
        mode="Archived price snapshots"
        note={
          <span className="font-mono tabular-nums">
            Matchday {todayDate} ·{' '}
            {fmtCount(Object.keys(fixtureSnapshots).length)} snapshot days
          </span>
        }
      />

      {storageWarning ? (
        <div
          role="alert"
          className="rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900"
        >
          <p className="font-semibold">Tickets may not be saved on this device</p>
          <p className="mt-1 text-amber-800">{storageWarning}</p>
        </div>
      ) : null}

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
      ) : (
        <>
          <section
            aria-label="Saved ticket backup and sync"
            className="rounded-xl border border-slate-200 bg-white px-4 py-3"
          >
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="text-sm font-semibold text-slate-900">
                  Backup &amp; restore
                </p>
                <p className="mt-0.5 text-xs text-slate-500">
                  Export a JSON backup, import one on another browser, or keep a
                  server copy of this archive.
                </p>
                <p
                  role={serverSync.status === 'error' ? 'alert' : 'status'}
                  className={`mt-1 text-xs ${
                    serverSync.status === 'error'
                      ? 'text-amber-700'
                      : 'text-slate-500'
                  }`}
                >
                  {serverStatusText}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={handleExportTickets}
                  disabled={savedTickets.length === 0}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-sm font-semibold text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg transition-colors disabled:opacity-60 cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" aria-hidden="true" />
                  Export JSON
                </button>
                <button
                  type="button"
                  onClick={() => importInputRef.current?.click()}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-sm font-semibold text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg transition-colors cursor-pointer"
                >
                  <Upload className="w-3.5 h-3.5" aria-hidden="true" />
                  Import JSON
                </button>
                <input
                  ref={importInputRef}
                  type="file"
                  accept="application/json,.json"
                  className="sr-only"
                  aria-label="Import saved tickets JSON file"
                  onChange={(event) => {
                    void handleImportFile(event);
                  }}
                />
                <button
                  type="button"
                  onClick={handleServerSync}
                  disabled={serverSync.status === 'syncing'}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-sm font-semibold text-white bg-emerald-700 hover:bg-emerald-800 rounded-lg transition-colors disabled:opacity-60 cursor-pointer"
                >
                  <RefreshCw
                    className={`w-3.5 h-3.5 ${
                      serverSync.status === 'syncing' ? 'animate-spin' : ''
                    }`}
                    aria-hidden="true"
                  />
                  {serverSync.status === 'syncing' ? 'Syncing…' : 'Back up now'}
                </button>
              </div>
            </div>
            {archiveFeedback && (
              <p
                role={archiveFeedback.kind === 'error' ? 'alert' : 'status'}
                className={`mt-2 text-xs ${
                  archiveFeedback.kind === 'error'
                    ? 'text-red-700'
                    : 'text-emerald-700'
                }`}
              >
                {archiveFeedback.text}
              </p>
            )}
          </section>

          {savedTickets.length === 0 ? (
            <EmptyState
              title="No saved tickets yet"
              description="Saving a pre-match ticket stores its legs, odds, stake and captured price snapshot here. Settlements and personal performance are tracked automatically as results arrive."
              action={
                <button
                  type="button"
                  onClick={onGoToSlate}
                  className="px-4 py-2 text-sm font-semibold text-white bg-emerald-700 hover:bg-emerald-800 rounded-lg transition-colors cursor-pointer"
                >
                  Build a ticket
                </button>
              }
            />
          ) : (
            <>
              <div
                aria-label="Saved ticket status"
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
                      ? `${fmtCount(analytics.live)} ticket${
                          analytics.live === 1 ? '' : 's'
                        } in play — all finished matches are settled`
                      : analytics.pending > 0
                        ? 'All finished matches are settled; open tickets are waiting on kickoff.'
                        : 'Every match on these tickets is settled.'}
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
