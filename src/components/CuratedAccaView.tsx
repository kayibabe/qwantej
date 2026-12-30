import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Bookmark,
  Check,
  Copy,
  RefreshCw,
  Trash2,
  Wand2,
} from 'lucide-react';
import type {
  AccaLeg,
  Fixture,
  FrameworkSlateSummary,
  MarketTicketTierId,
} from '../types/fixtures.ts';
import { formatTicketForCopy } from '../utils/accaMath.ts';
import { fmtCount, fmtOdds } from '../utils/format.ts';
import { noQualifiedPicksCopy } from '../utils/frameworkAvailability.ts';
import { isPreMatchFixture } from '../utils/priceQuality.ts';
import { MAX_RECOMMENDED_LEGS, guardTicket } from '../utils/ticketGuard.ts';
import type { SortDirection, SortState } from '../utils/tableSort.ts';
import { SORT_ASC, toggleSort } from '../utils/tableSort.ts';
import { researchCopy } from '../utils/researchCopy.ts';
import { RationalePanel } from './tickets/RationalePanel.tsx';
import { TicketReviewLegTable } from './tickets/TicketReviewLegTable.tsx';
import { PageHeader } from './ui/PageHeader.tsx';
import { EmptyState, LoadingState } from './ui/States.tsx';

interface CuratedAccaViewProps {
  strategyName: string;
  strategySummary: string;
  displayDate: string;
  isFetchingDate: boolean;
  legs: AccaLeg[];
  fixtures: Fixture[];
  /** Matchday framework summary, used to explain an empty auto-built ticket. */
  framework?: FrameworkSlateSummary;
  /** Active market-priced tier, or null for the legacy model/edge builder. */
  marketTier?: MarketTicketTierId | null;
  /** Suggested ticket name, kept unchanged into review and save. */
  slipName?: string | null;
  minOdds: number;
  stake: number;
  onGoToSlate: () => void;
  onOpenArchive: () => void;
  /** Resolves only once the ticket has actually been persisted. */
  onSaveTicket: (stake: number) => Promise<boolean>;
  onAutoComplete: () => void;
  /** True when this exact ticket (selections, matchday, stake) is already archived. */
  isTicketSaved: boolean;
  /** Non-null when localStorage could not persist one or more saved tickets. */
  storageWarning?: string | null;
  /** Drops a single selection from the ticket. */
  onRemoveLeg: (fixtureId: string) => void;
  /** Drops every selection, leaving an empty ticket. */
  onClearAll: () => void;
}

type SaveState = 'idle' | 'saving' | 'saved' | 'failed';

/**
 * Review of the currently selected ticket. It never builds a second
 * accumulator: adding picks stays on the slate, while removing one leg or
 * clearing the ticket are offered here as destructive edits.
 */
export function CuratedAccaView({
  strategyName,
  strategySummary,
  displayDate,
  isFetchingDate,
  legs,
  fixtures,
  framework,
  marketTier = null,
  slipName = null,
  minOdds,
  stake,
  onGoToSlate,
  onOpenArchive,
  onSaveTicket,
  onAutoComplete,
  onRemoveLeg,
  onClearAll,
  isTicketSaved,
  storageWarning = null,
}: CuratedAccaViewProps) {
  const [copied, setCopied] = useState(false);
  const [saveState, setSaveState] = useState<SaveState>('idle');
  const [saveError, setSaveError] = useState<string | null>(null);
  // Ticket order is meaningful, so sorting starts switched off.
  const [legSort, setLegSort] = useState<SortState>({
    key: null,
    direction: SORT_ASC,
  });

  const fixtureMap = new Map(fixtures.map((fixture) => [fixture.id, fixture]));
  const startedLeg =
    legs.find((leg) => {
      const fixture = fixtureMap.get(leg.fixtureId);
      return fixture ? !isPreMatchFixture(fixture) : false;
    }) ?? null;
  const canSave = legs.length > 0 && startedLeg === null;
  /**
   * Save stays truthful after the click: the archive holds this exact ticket,
   * so the confirmation must not time out back into an offering Save button.
   */
  const showSaved = (saveState === 'saved' || isTicketSaved) && !storageWarning;
  const showSavedNotStored =
    (saveState === 'saved' || isTicketSaved) && !!storageWarning;
  const isWideSlip = legs.length > MAX_RECOMMENDED_LEGS;
  const guard = guardTicket(legs, {
    wideResearchSlip: isWideSlip,
    ...(marketTier ? { marketTier } : {}),
  });
  const noQualifiedCopy = marketTier
    ? null
    : noQualifiedPicksCopy(framework, fixtures);
  const marketEmptyCopy =
    marketTier && legs.length === 0
      ? {
          headline: `No market-priced ${marketTier === 'conservative' ? 'Conservative' : 'Balanced'} ticket today`,
          detail:
            'The tier builder needs three pre-match legs inside its odds band with acceptable bookmaker margin and no correlation conflict. Pick odds manually from the fixture board, or choose another ticket shape.',
        }
      : null;
  const emptyCopy = marketEmptyCopy ?? noQualifiedCopy;

  const handleCopy = async () => {
    if (legs.length === 0) return;
    try {
      await navigator.clipboard.writeText(
        formatTicketForCopy(legs, stake, displayDate, fixtures)
      );
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Ignore clipboard restriction
    }
  };

  useEffect(() => {
    setSaveState('idle');
    setSaveError(null);
  }, [legs, stake]);

  useEffect(() => {
    if (saveState !== 'saved' && saveState !== 'failed') return;
    const timer = window.setTimeout(() => setSaveState('idle'), 2500);
    return () => window.clearTimeout(timer);
  }, [saveState]);

  const handleSave = async () => {
    if (!canSave || saveState === 'saving' || isTicketSaved) return;
    setSaveState('saving');
    setSaveError(null);
    try {
      const saved = await onSaveTicket(stake);
      if (!saved) {
        setSaveError('The ticket could not be saved. Check your sign-in and try again.');
      }
      setSaveState(saved ? 'saved' : 'failed');
    } catch (err) {
      setSaveError(
        err instanceof Error ? err.message : 'Could not save your ticket.'
      );
      setSaveState('failed');
    }
  };

  const handleSort = (
    key: string,
    defaultDirection: SortDirection = SORT_ASC
  ) => {
    setLegSort((prev) => toggleSort(prev, key, defaultDirection));
  };

  return (
    <section aria-label="Ticket Review" className="space-y-6">
      <PageHeader
        eyebrow={`Ticket review · ${displayDate}`}
        title="Ticket Review"
        description={`A review of the selected ${strategyName} ticket — odds, settlement and rationale only, not a second builder. Remove a single leg or clear the ticket below; add or swap picks on the fixture board. ${strategySummary}`}
        descriptionClassName="w-full max-w-none"
        scope="personal"
        meta={
          <>
            {slipName && (
              <>
                <span className="font-semibold text-slate-800">{slipName}</span>
                <span aria-hidden="true"> · </span>
              </>
            )}
            {fmtCount(legs.length)} {legs.length === 1 ? 'leg' : 'legs'} ·
            minimum {fmtOdds(minOdds)} odds qualification
          </>
        }
      />

      {isFetchingDate ? (
        <LoadingState
          label={`Loading matches and building accumulator ticket for ${displayDate}…`}
          count={2}
        />
      ) : (
        <>

      {startedLeg && (
        <div
          role="status"
          className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-2.5 text-sm text-amber-800"
        >
          Save disabled — {startedLeg.homeTeam} vs {startedLeg.awayTeam} has
          already kicked off. Remove the started selection to save a pre-match
          ticket.
        </div>
      )}

      {isWideSlip && (
        <div
          role="status"
          className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-sm leading-relaxed text-emerald-900"
        >
          <span className="font-semibold">{researchCopy.wideSlip}</span>{' '}
          All {fmtCount(legs.length)} picks were kept. Bookmaker margin compounds
          with each added leg.
        </div>
      )}

      <RationalePanel
        guard={guard}
        legs={legs}
        strategyName={strategyName}
        minOdds={minOdds}
      />

      {/* Leg-by-Leg Ledger */}
      {legs.length === 0 ? (
        <EmptyState
          title={
            emptyCopy
              ? emptyCopy.headline
              : 'No selections currently on the ticket'
          }
          description={
            emptyCopy
              ? emptyCopy.detail
              : 'Generate a qualifying accumulator or build one on the fixture board. This review updates whenever the selected ticket changes.'
          }
          action={
            emptyCopy ? (
              <button
                type="button"
                onClick={onGoToSlate}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-sm font-semibold text-white bg-emerald-700 hover:bg-emerald-800 rounded-lg transition-colors cursor-pointer"
              >
                <span>Pick on the fixture board</span>
                <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            ) : (
              <button
                type="button"
                onClick={onAutoComplete}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-sm font-semibold text-white bg-emerald-700 hover:bg-emerald-800 rounded-lg transition-colors cursor-pointer"
              >
                <Wand2 className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Auto-complete from slate</span>
              </button>
            )
          }
        />
      ) : (
        <TicketReviewLegTable
          legs={legs}
          fixtures={fixtures}
          displayDate={displayDate}
          legSort={legSort}
          onSort={handleSort}
          onRestoreOrder={() => setLegSort({ key: null, direction: SORT_ASC })}
          onRemoveLeg={onRemoveLeg}
        />
      )}

      {/* Single primary action; copy/save stay available but demoted. */}
      {saveError && saveState === 'failed' && (
        <p
          role="alert"
          className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700"
        >
          {saveError}
        </p>
      )}
      {storageWarning ? (
        <p
          role="alert"
          className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-800"
        >
          <span className="font-semibold">Not stored on this device.</span> {storageWarning}
        </p>
      ) : null}
      <footer className="flex flex-col gap-3 rounded-xl border border-slate-200 bg-white px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
        <p className="text-xs text-slate-500">
          Remove a leg or clear the ticket here; add picks on the fixture board.
        </p>
        <div
          role="group"
          aria-label="Ticket review actions"
          className="flex flex-wrap items-center gap-2"
        >
          <button
            type="button"
            onClick={handleCopy}
            disabled={legs.length === 0 || isFetchingDate}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-sm font-semibold text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap cursor-pointer"
          >
            {copied ? (
              <>
                <Check className="w-3.5 h-3.5 text-emerald-700" aria-hidden="true" />
                <span>Copied Ticket</span>
              </>
            ) : (
              <>
                <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Copy Formatted Ticket</span>
              </>
            )}
          </button>

          <button
            type="button"
            onClick={() => void handleSave()}
            disabled={
              !canSave || isFetchingDate || saveState === 'saving' || isTicketSaved
            }
            title={
              startedLeg
                ? 'This ticket contains a match that has already started.'
                : isTicketSaved && storageWarning
                  ? 'This ticket is in this session, but browser storage could not persist it.'
                  : isTicketSaved
                    ? 'This exact ticket is already in Saved Tickets.'
                    : 'Save this ticket to your archive'
            }
            aria-live="polite"
            className="inline-flex items-center gap-1.5 px-3 py-2 text-sm font-semibold text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap cursor-pointer"
          >
            {saveState === 'saving' ? (
              <>
                <RefreshCw className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                <span>Saving...</span>
              </>
            ) : showSavedNotStored ? (
              <>
                <AlertTriangle className="w-3.5 h-3.5 text-amber-600" aria-hidden="true" />
                <span>Saved in app ? storage full</span>
              </>
            ) : showSaved ? (
              <>
                <Check className="w-3.5 h-3.5 text-emerald-700" aria-hidden="true" />
                <span>Saved</span>
              </>
            ) : saveState === 'failed' ? (
              <>
                <AlertTriangle className="w-3.5 h-3.5 text-red-600" aria-hidden="true" />
                <span>Save failed - retry</span>
              </>
            ) : (
              <>
                <Bookmark className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Save Ticket</span>
              </>
            )}
          </button>

          <button
            type="button"
            onClick={onGoToSlate}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-sm font-semibold text-white bg-emerald-700 hover:bg-emerald-800 rounded-lg transition-colors whitespace-nowrap cursor-pointer"
          >
            <span>Edit on Fixture Board</span>
            <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
          </button>

          <button
            type="button"
            onClick={onClearAll}
            disabled={legs.length === 0 || isFetchingDate}
            title="Remove every match from this ticket"
            className="inline-flex items-center gap-1.5 px-3 py-2 text-sm font-semibold text-slate-500 bg-white border border-slate-200 hover:text-red-600 hover:border-red-200 hover:bg-red-50 disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap cursor-pointer"
          >
            <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Clear Ticket</span>
          </button>
        </div>
      </footer>

      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-white px-4 py-3 text-sm">
        <p className="text-slate-600">
          Saved ticket history and settlement tracking live in Saved Tickets.
        </p>
        <button
          type="button"
          onClick={onOpenArchive}
          className="inline-flex items-center gap-1.5 text-sm font-semibold text-emerald-700 hover:text-emerald-800 cursor-pointer"
        >
          Open Saved Tickets
          <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
      </div>
        </>
      )}
    </section>
  );
}
