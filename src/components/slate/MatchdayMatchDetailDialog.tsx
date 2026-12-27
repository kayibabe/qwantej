import { useRef } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import type { AccaLeg, Fixture, MarketOption } from '../../types/fixtures.ts';
import type { MatchDetailPackage } from '../../types/matchDetail.ts';
import {
  evaluateMarketSettlement,
} from '../../utils/accaMath.ts';
import { ticketPolicyFor } from '../../utils/marketPolicy.ts';
import { isHiddenGoalMarket } from '../../utils/marketSelection.ts';
import { isPreMatchFixture } from '../../utils/priceQuality.ts';
import { fmtFixed, fmtPercent } from '../../utils/format.ts';
import { formatOddsValue } from '../../utils/oddsFormat.ts';
import { MatchDetailSections } from '../fixtures/MatchDetailSections.tsx';
import { SettlementLabel } from '../SettlementLabel.tsx';
import { useOddsFormat } from '../ui/OddsFormat.tsx';
import { useModalBehavior } from '../ui/useModalBehavior.ts';
import { FrameworkBadge } from './deskShared.tsx';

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

/** One labelled fact in the match-details grid. */
function DetailItem({
  label,
  value,
}: {
  label: string;
  value: string;
}) {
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
 * The full intelligence stack for one match, opened from the register or the
 * scored-picks table.
 *
 * It reuses the same archived package the Saved Slips detail dialog reads
 * (model, goals, referee/cards, de-vigged odds, qualified picks) and adds the
 * one thing this desk needs: the priced markets as ticket controls. The slate
 * fixture is the fallback, so a match whose archive is missing still opens
 * with its prices and result.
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
  const format = useOddsFormat();
  const dialogRef = useRef<HTMLDivElement>(null);
  const closeButtonRef = useRef<HTMLButtonElement>(null);

  useModalBehavior({
    onClose,
    dialogRef,
    initialFocusRef: closeButtonRef,
  });

  // The live slate fixture is the ticketing source (it carries the current
  // framework decisions and prices). The archived copy only fills gaps: some
  // archived markets keep a replayed framework decision the live row lost.
  const source = fixture;
  // Research views (AI desk, positive reads, O25, ROI tables) only hold a row
  // of team names, so the fixture they open is a thin shell. The archive is
  // then the real display source for identity and prices.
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
  const venue = context?.venue ?? source.venue ?? archiveFixture?.venue ?? '';
  // The archive is the display source for a fixture opened from research views.
  const score = scoreLine(marketFixture);
  const refereeName = context?.referee ?? source.referee ?? 'Not named';  const round = context?.round ?? source.round ?? null;
  const season = context?.season ?? source.leagueSeason ?? null;
  const elapsed = context?.elapsed ?? marketFixture.elapsed ?? null;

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
  const clockNote =
    marketFixture.status === 'Live'
      ? 'Score and clock refresh from the live feed every minute while this match is in play.'
      : marketFixture.status === 'Finished'
        ? 'Final score from the frozen matchday archive. Prices stay as they were quoted before kickoff.'
        : marketFixture.status === 'Void'
          ? 'This match was void. Stakes are returned where a market settled on it.'
          : marketFixture.awaitingResult
            ? 'Kickoff has passed but the feed has not published a final score yet. Picks stay pending until it does.'
            : 'Kickoff and prices are frozen for this matchday. The score and clock appear here once the live feed reports them.';
  const archivedById = new Map(
    (archiveFixture?.allMarkets ?? archiveFixture?.markets ?? []).map(
      (market) => [market.id, market]
    )
  );
  const heldMarketId =
    selectedLegs.find((leg) => leg.fixtureId === source.id)?.marketId ?? null;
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
  const selectedByFixture = new Map(
    selectedLegs.map((leg) => [leg.fixtureId, leg])
  );
  const heldLeg = selectedByFixture.get(source.id) ?? null;
  // The ticket holds at most one market per match, so the dialog shows one
  // selector: the row it points at is the leg already on the ticket.
  const heldMarket = heldLeg
    ? markets.find((market) => market.id === heldLeg.marketId) ?? null
    : null;

  const blockedReason = (market: MarketOption): string | null => {
    if (!isPreMatchFixture(source)) {
      return 'This match has started, so its price can no longer be placed.';
    }
    const policy = ticketPolicyFor(market, source);
    if (!policy.allowInTicket) return policy.reason;
    return null;
  };

  const selectableCount = markets.filter(
    (market) => blockedReason(market) === null
  ).length;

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
              Match detail · {context?.matchDate ?? source.matchDate}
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

        <div className="space-y-5 overflow-y-auto px-5 py-5">
          {/* The frozen match card: identity, score, clock and provenance. */}
          <section
            aria-label="Match details"
            className="space-y-3 rounded-xl border border-slate-200 bg-slate-50/70 px-4 py-3.5"
          >
            <dl className="grid grid-cols-2 gap-x-4 gap-y-2.5 text-sm sm:grid-cols-3">
              <DetailItem
                label="Kickoff"
                value={`${context?.matchDate ?? source.matchDate}, ${kickoff}`}
              />
              <DetailItem label="Venue" value={venue || 'Not published'} />
              <DetailItem label="Referee" value={refereeName} />
              <DetailItem label="Round" value={round ?? 'Not published'} />
              <DetailItem label="League" value={competition} />
              <DetailItem
                label="Season"
                value={season !== null ? String(season) : 'Not published'}
              />
            </dl>
            <p className="text-xs leading-relaxed text-slate-500">{clockNote}</p>
            {heldLeg && (
              <p className="flex flex-wrap items-center gap-x-2 gap-y-1 border-t border-slate-200 pt-2.5 text-xs">
                <span className="font-semibold uppercase tracking-wide text-slate-500">
                  In your ticket
                </span>
                <span className="font-medium text-slate-800">
                  {heldLeg.marketLabel}
                </span>
                <span className="font-mono tabular-nums text-slate-500">
                  @ {formatOddsValue(heldLeg.odds, format)}
                </span>
              </p>
            )}
          </section>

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
            <MatchDetailSections detail={detail} />
          ) : (
            !isLoading && (
              <p className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-600">
                No packaged intelligence is archived for this match yet. Its
                prices and result below are still authoritative.
              </p>
            )
          )}

          {/* Ticket controls: every priced market, not only the qualified ones. */}
          <section className="space-y-2 border-t border-slate-200 pt-4">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h3 className="text-sm font-semibold text-slate-900">
                {onToggleMarket ? 'Markets on the slate' : 'Archived markets'}
              </h3>
              <span className="text-xs text-slate-500">
                {onToggleMarket
                  ? `${selectableCount} selectable of ${markets.length}`
                  : `${markets.length} ${markets.length === 1 ? 'market' : 'markets'}`}
              </span>
            </div>
            {markets.length === 0 ? (
              <p className="text-sm text-slate-500">
                No priced markets were archived for this match.
              </p>
            ) : onToggleMarket ? (
              <div className="space-y-2">
                <fieldset className="min-w-0">
                  <legend className="mb-1 text-xs font-medium text-slate-600">
                    One market per match · choosing another replaces the current
                    pick
                  </legend>
                  <ul className="max-h-80 divide-y divide-slate-100 overflow-y-auto rounded-lg border border-slate-200">
                    {markets.map((market) => {
                      const framework = market.framework;
                      const checked = heldLeg?.marketId === market.id;
                      const reason = blockedReason(market);
                      const disabled = reason !== null && !checked;
                      return (
                        <li
                          key={market.id}
                          className={checked ? 'bg-emerald-50/70' : ''}
                        >
                          <label
                            className={`flex items-center gap-3 px-3 py-2 ${
                              disabled
                                ? 'cursor-not-allowed opacity-60'
                                : 'cursor-pointer hover:bg-slate-50'
                            }`}
                            title={
                              reason ??
                              (checked
                                ? 'Selected for this match'
                                : 'Select this market')
                            }
                          >
                            <input
                              type="radio"
                              name={`matchday-market-${source.id}`}
                              checked={checked}
                              disabled={disabled}
                              onChange={() => onToggleMarket(source, market)}
                              aria-label={`${homeTeam} v ${awayTeam}: ${market.label}`}
                              className="h-4 w-4 shrink-0 border-slate-300 accent-emerald-700 disabled:opacity-40"
                            />
                            <div className="min-w-0 flex-1">
                              <p className="truncate text-sm font-medium text-slate-800">
                                {market.label}
                              </p>
                              <p className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-500">
                                <span>{market.marketType}</span>
                                {framework && (
                                  <FrameworkBadge
                                    status={framework.status}
                                    label={framework.status
                                      .replace('_', ' ')
                                      .toLowerCase()}
                                  />
                                )}
                                {framework?.confidence && (
                                  <span>{framework.confidence}</span>
                                )}
                              </p>
                            </div>
                            <div className="text-right">
                              <p className="font-mono text-sm font-semibold tabular-nums text-slate-900">
                                {formatOddsValue(market.odds, format)}
                              </p>
                              <p className="font-mono text-xs tabular-nums text-slate-500">
                                {fmtPercent(
                                  framework?.pModel !== null &&
                                    framework?.pModel !== undefined
                                    ? framework.pModel * 100
                                    : market.fairProbability ??
                                        market.impliedProbability,
                                  0
                                )}
                                {framework?.edge !== null &&
                                  framework?.edge !== undefined && (
                                    <span className="ml-1.5 text-emerald-700">
                                      {fmtFixed(framework.edge * 100, 1, {
                                        sign: true,
                                      })}
                                    </span>
                                  )}
                              </p>
                            </div>
                            <SettlementLabel
                              status={evaluateMarketSettlement(
                                settlementFixture,
                                market
                              )}
                              past
                            />
                          </label>
                        </li>
                      );
                    })}
                  </ul>
                </fieldset>
                {heldMarket && (
                  <button
                    type="button"
                    onClick={() => onToggleMarket(source, heldMarket)}
                    className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-semibold text-slate-600 transition-colors hover:bg-slate-50 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-700"
                  >
                    Remove {heldMarket.label} from the ticket
                  </button>
                )}
              </div>
            ) : (
              <ul className="max-h-80 divide-y divide-slate-100 overflow-y-auto rounded-lg border border-slate-200">
                {markets.map((market) => {
                  const framework = market.framework;
                  return (
                    <li
                      key={market.id}
                      className="flex items-center gap-3 px-3 py-2"
                    >
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-medium text-slate-800">
                          {market.label}
                        </p>
                        <p className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-500">
                          <span>{market.marketType}</span>
                          {framework && (
                            <FrameworkBadge
                              status={framework.status}
                              label={framework.status
                                .replace('_', ' ')
                                .toLowerCase()}
                            />
                          )}
                          {framework?.confidence && (
                            <span>{framework.confidence}</span>
                          )}
                        </p>
                      </div>
                      <div className="text-right">
                        <p className="font-mono text-sm font-semibold tabular-nums text-slate-900">
                          {formatOddsValue(market.odds, format)}
                        </p>
                        <p className="font-mono text-xs tabular-nums text-slate-500">
                          {fmtPercent(
                            framework?.pModel !== null &&
                              framework?.pModel !== undefined
                              ? framework.pModel * 100
                              : market.fairProbability ??
                                  market.impliedProbability,
                            0
                          )}
                          {framework?.edge !== null &&
                            framework?.edge !== undefined && (
                              <span className="ml-1.5 text-emerald-700">
                                {fmtFixed(framework.edge * 100, 1, {
                                  sign: true,
                                })}
                              </span>
                            )}
                        </p>
                      </div>
                      <SettlementLabel
                        status={evaluateMarketSettlement(
                          settlementFixture,
                          market
                        )}
                        past
                      />
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 bg-slate-50 px-5 py-3">
          <p className="text-xs text-slate-500">
            {onToggleMarket
              ? 'Prices are the frozen matchday quotes. Selections join the same ticket as the Picks table.'
              : 'Prices are the frozen matchday quotes from the archive. This fixture is outside the current matchday, so it opens read-only.'}
          </p>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg px-3 py-1.5 text-sm font-semibold text-slate-600 hover:bg-slate-200 cursor-pointer"
            >
              Close
            </button>
            {heldLeg && onOpenTicket && (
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
