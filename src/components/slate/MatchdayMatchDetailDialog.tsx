import { useRef } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import type { AccaLeg, Fixture, MarketOption } from '../../types/fixtures.ts';
import type { MatchDetailPackage } from '../../types/matchDetail.ts';
import { ticketPolicyFor } from '../../utils/marketPolicy.ts';
import { isHiddenGoalMarket } from '../../utils/marketSelection.ts';
import { isPreMatchFixture } from '../../utils/priceQuality.ts';
import { buildMarketBoardRowsFromMarkets } from '../../utils/matchMarketBoard.ts';
import { MatchDetailSections } from '../fixtures/MatchDetailSections.tsx';
import { MatchMarketBoard } from '../fixtures/MatchMarketBoard.tsx';
import { useModalBehavior } from '../ui/useModalBehavior.ts';

interface MatchdayMatchDetailDialogProps {
  /** The fixture as it sits on the slate. Always available. */
  fixture: Fixture;
  /** The archived copy returned by the detail endpoint, when it differs. */
  archiveFixture: Fixture | null;
  /** Packaged intelligence for this match, when the archive covers it. */
  detail: MatchDetailPackage | null;
  isLoading: boolean;
  error: string | null;
  selectedLegs: AccaLeg[];
  /**
   * Present when this fixture is on the current slate and its markets can
   * join the ticket. Omitted for read-only detail from other views.
   */
  onToggleMarket?: (fixture: Fixture, market: MarketOption) => void;
  onOpenTicket?: () => void;
  onClose: () => void;
}

function scoreLine(fixture: Fixture): string | null {
  const home = fixture.score?.home;
  const away = fixture.score?.away;
  if (typeof home !== 'number' || typeof away !== 'number') return null;
  return `${home} – ${away}`;
}

/** One labelled fact in the collapsible match-facts grid. */
function DetailItem({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs font-medium uppercase tracking-wide text-slate-500">
        {label}
      </dt>
      <dd className="mt-0.5 truncate font-medium text-slate-800" title={value}>
        {value}
      </dd>
    </div>
  );
}

/**
 * The full match surface, opened from the register, picks, ticket or a
 * research view.
 *
 * Decision comes first: model picks, then the match read, then one market
 * board with explicit ticket controls (or a read-only archive board). The
 * matchday fixture remains the ticketing source; the archived copy only fills
 * gaps for thin research rows.
 */
export function MatchdayMatchDetailDialog({
  fixture,
  archiveFixture,
  detail,
  isLoading,
  error,
  selectedLegs,
  onToggleMarket,
  onOpenTicket,
  onClose,
}: MatchdayMatchDetailDialogProps) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const closeButtonRef = useRef<HTMLButtonElement>(null);

  useModalBehavior({
    onClose,
    dialogRef,
    initialFocusRef: closeButtonRef,
  });

  const source = fixture;
  const marketFixture =
    (fixture.allMarkets ?? fixture.markets).length > 0
      ? fixture
      : archiveFixture ?? fixture;
  const settlementFixture = marketFixture === fixture ? source : marketFixture;
  const context = detail?.context ?? null;
  const homeTeam = context?.homeTeam ?? source.homeTeam;
  const awayTeam = context?.awayTeam ?? source.awayTeam;
  const competition = context?.competition ?? source.competition;
  const kickoff = context?.kickoffTime ?? source.kickoffTime;
  const matchDate = context?.matchDate ?? source.matchDate;
  const venue = (context?.venue ?? source.venue ?? archiveFixture?.venue ?? '').trim();
  const score = scoreLine(marketFixture);
  const refereeName = (context?.referee ?? source.referee ?? '').trim();
  const round = context?.round ?? source.round ?? null;
  const season = context?.season ?? source.leagueSeason ?? null;
  const elapsed = context?.elapsed ?? marketFixture.elapsed ?? null;

  // A fixture can be on the current slate and still be finished or live. In
  // that case its prices are archived numbers, never an add-to-ticket action.
  const ticketable = Boolean(onToggleMarket) && isPreMatchFixture(source);

  const statusLabel =
    marketFixture.status === 'Live'
      ? `LIVE${elapsed !== null ? ` ${elapsed}'` : ''}`
      : marketFixture.status === 'Finished'
        ? marketFixture.awaitingResult
          ? 'FULL TIME · SCORE UNCONFIRMED'
          : 'FULL TIME'
        : marketFixture.status === 'Void'
          ? 'VOID'
          : marketFixture.awaitingResult
            ? 'AWAITING RESULT'
            : 'SCHEDULED';
  const statusTone =
    marketFixture.status === 'Live'
      ? 'border-red-200 bg-red-50 text-red-700'
      : marketFixture.status === 'Finished'
        ? 'border-slate-200 bg-slate-100 text-slate-600'
        : marketFixture.status === 'Void' || marketFixture.awaitingResult
          ? 'border-amber-200 bg-amber-50 text-amber-700'
          : 'border-sky-200 bg-sky-50 text-sky-700';

  const readOnlyReason =
    marketFixture.status === 'Live'
      ? 'This match is live'
      : marketFixture.status === 'Finished'
        ? 'This match has finished'
        : marketFixture.status === 'Void'
          ? 'This match was void'
          : marketFixture.awaitingResult
            ? 'This match is awaiting a result'
            : 'This fixture is outside the current matchday';

  const footerNote = ticketable
    ? 'Frozen pre-match prices. One market per match: adding another replaces the current pick.'
    : `${readOnlyReason}. Prices are frozen pre-kickoff quotes and cannot be added to a ticket.`;

  const archivedById = new Map(
    (archiveFixture?.allMarkets ?? archiveFixture?.markets ?? []).map(
      (market) => [market.id, market]
    )
  );
  const heldLeg =
    selectedLegs.find((leg) => leg.fixtureId === source.id) ?? null;
  const heldMarketId = heldLeg?.marketId ?? null;
  const markets = (marketFixture.allMarkets ?? marketFixture.markets)
    .map((market) =>
      market.framework
        ? market
        : {
            ...market,
            framework: archivedById.get(market.id)?.framework,
          }
    )
    // Quarter and integer goal lines are not listed, but a line already on the
    // ticket stays visible so it can be removed.
    .filter(
      (market) =>
        !isHiddenGoalMarket(market, marketFixture) ||
        market.id === heldMarketId
    );

  const blockedReason = (market: MarketOption): string | null => {
    if (!isPreMatchFixture(source)) {
      return 'This match has started, so its price can no longer be placed.';
    }
    const policy = ticketPolicyFor(market, source);
    if (!policy.allowInTicket) return policy.reason;
    return null;
  };

  const boardRows = buildMarketBoardRowsFromMarkets(markets, {
    settlementFixture,
    heldMarketId,
    blockedReason,
  });

  const facts: Array<{ label: string; value: string }> = [
    { label: 'Kickoff', value: `${matchDate}, ${kickoff}` },
  ];
  if (venue) facts.push({ label: 'Venue', value: venue });
  if (refereeName) facts.push({ label: 'Referee', value: refereeName });
  if (round) facts.push({ label: 'Round', value: round });
  facts.push({ label: 'League', value: competition });
  if (season !== null) facts.push({ label: 'Season', value: String(season) });

  const factsSummary = [venue, refereeName].filter(Boolean).join(' · ');
  const showReviewTicket = Boolean(
    ticketable && onOpenTicket && (heldLeg || selectedLegs.length > 0)
  );

  const marketBoard = (
    <MatchMarketBoard
      rows={boardRows}
      onToggleMarket={
        ticketable && onToggleMarket
          ? (market) => onToggleMarket(source, market)
          : undefined
      }
      title={ticketable ? 'Markets on the slate' : 'Archived markets'}
      subtitle={
        ticketable
          ? 'One market per match. Use Add to ticket; choosing another market replaces the current pick.'
          : 'Read-only archive prices. No selection can be added to a ticket.'
      }
      emptyMessage="No priced markets were archived for this match."
      fixtureId={source.id}
      whyNotByMarketId={Object.fromEntries((detail?.verdict?.marketAdvice?.candidates ?? []).map((c) => [c.marketId, { why: c.why, whyNot: c.whyNot }]))}
    />
  );

  return createPortal(
    <div className="fixed inset-0 z-50 flex items-end justify-center sm:items-center sm:p-6">
      <div
        className="absolute inset-0 bg-slate-900/60"
        onClick={onClose}
        aria-hidden="true"
      />

      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="matchday-match-detail-title"
        className="relative flex max-h-[92vh] w-full flex-col overflow-hidden rounded-t-2xl bg-white shadow-2xl sm:max-w-5xl sm:rounded-2xl lg:max-w-6xl"
      >
        <div className="flex items-start justify-between gap-3 border-b border-slate-200 px-5 py-4">
          <div className="min-w-0 flex-1">
            <p className="text-xs font-medium uppercase tracking-wide text-slate-500">
              Match detail
            </p>
            <h2 id="matchday-match-detail-title" className="sr-only">
              {homeTeam} vs {awayTeam}
            </h2>

            {/* Scoreboard: one team each side of the score, like a coupon. */}
            <div className="mt-2 grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-3">
              <p
                className="truncate text-right text-base font-bold text-slate-900 sm:text-lg"
                title={homeTeam}
              >
                {homeTeam}
              </p>
              <div className="text-center">
                <p className="font-mono text-2xl font-bold tabular-nums text-slate-900 sm:text-3xl">
                  {score ?? 'v'}
                </p>
                <span
                  className={`mt-1 inline-flex items-center whitespace-nowrap rounded-full border px-2 py-0.5 text-[11px] font-bold uppercase tracking-wide ${statusTone}`}
                >
                  {statusLabel}
                </span>
              </div>
              <p
                className="truncate text-base font-bold text-slate-900 sm:text-lg"
                title={awayTeam}
              >
                {awayTeam}
              </p>
            </div>
            <p className="mt-2 text-center text-xs text-slate-500">
              {competition}
              {round ? ` · ${round}` : ''} · {matchDate}, {kickoff}
            </p>
          </div>
          <button
            ref={closeButtonRef}
            type="button"
            onClick={onClose}
            aria-label="Close match detail"
            className="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-lg p-2 text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-900 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-700"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <div className="space-y-4 overflow-y-auto px-5 py-5">
          {!ticketable && (
            <div
              role="status"
              className="rounded-lg border border-slate-300 bg-slate-100 px-3 py-2 text-xs font-medium leading-relaxed text-slate-700"
            >
              Read-only — {readOnlyReason.toLowerCase()}. Prices are frozen
              pre-kickoff quotes and cannot be added to a ticket.
            </div>
          )}

          <details className="group rounded-xl border border-slate-200 bg-slate-50/70">
            <summary className="flex cursor-pointer list-none flex-wrap items-center justify-between gap-x-3 gap-y-1 rounded-xl px-4 py-2.5 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-700 [&::-webkit-details-marker]:hidden">
              <span className="text-xs font-semibold uppercase tracking-wide text-slate-600">
                Match facts
              </span>
              <span className="min-w-0 truncate text-xs text-slate-500">
                {factsSummary || `${competition} · ${kickoff}`}
              </span>
            </summary>
            <dl className="grid grid-cols-2 gap-x-4 gap-y-2.5 border-t border-slate-200 px-4 py-3 text-sm sm:grid-cols-3">
              {facts.map((fact) => (
                <DetailItem
                  key={fact.label}
                  label={fact.label}
                  value={fact.value}
                />
              ))}
            </dl>
          </details>

          {isLoading && (
            <p
              role="status"
              className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-500"
            >
              Loading the archived matchday…
            </p>
          )}

          {error && (
            <div
              role="alert"
              className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800"
            >
              {error}
            </div>
          )}

          {detail ? (
            <MatchDetailSections detail={detail} marketBoard={marketBoard} />
          ) : (
            <>
              {!isLoading && (
                <p className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-600">
                  No packaged intelligence is archived for this match yet. Its
                  prices and result below are still authoritative.
                </p>
              )}
              {marketBoard}
            </>
          )}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 bg-slate-50 px-5 py-3">
          <p className="max-w-xl text-xs text-slate-500">{footerNote}</p>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg px-3 py-1.5 text-sm font-semibold text-slate-600 hover:bg-slate-200 cursor-pointer"
            >
              Close
            </button>
            {showReviewTicket && (
              <button
                type="button"
                onClick={onOpenTicket}
                className="rounded-lg bg-emerald-700 px-3.5 py-1.5 text-sm font-semibold text-white hover:bg-emerald-800 cursor-pointer"
              >
                Review ticket
              </button>
            )}
          </div>
        </div>
      </div>
    </div>,
    document.body
  );
}
