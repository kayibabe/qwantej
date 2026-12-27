import { useMemo, useState } from 'react';
import { ArrowRight } from 'lucide-react';
import type {
  DailySlateResponse,
  Fixture,
  SettlementStatus,
} from '../../types/fixtures.ts';
import type { PickAnalyticsResponse } from '../../types/analytics.ts';
import type { LedgerSummary, LedgerTicket } from '../../types/ledger.ts';
import type { ModelRecord, ScoredPickRow } from '../../utils/slateDesk.ts';
import {
  countQualifiedPicks,
  shortIsoDate,
  slateOverview,
  summarisePickRecord,
} from '../../utils/slateDesk.ts';
import {
  fmtCount,
  fmtPercent,
  fmtSignedPercent,
  fmtUnits,
} from '../../utils/format.ts';
import { formatOddsValue } from '../../utils/oddsFormat.ts';
import {
  SORT_ASC,
  SORT_DESC,
  sortRows,
  type SortAccessors,
  type SortState,
} from '../../utils/tableSort.ts';
import { pnlTone } from '../../utils/uiTone.ts';
import { InfoHint, MetricCell } from '../ui/DataCard.tsx';
import {
  RecordSortControl,
  type RecordSortChoice,
} from '../ui/RecordList.tsx';
import { OddsFormatToggle, useOddsFormat } from '../ui/OddsFormat.tsx';
import { SettlementLabel } from '../SettlementLabel.tsx';
import { ScoredPickList } from './ScoredPickList.tsx';
import { DeskPanel, RoiValue } from './deskShared.tsx';

interface MatchdayDashboardProps {
  slate: DailySlateResponse;
  scoredPicks: ScoredPickRow[];
  modelRecord: ModelRecord;
  analytics: PickAnalyticsResponse | null;
  analyticsLoading: boolean;
  ledger: LedgerSummary | null;
  ledgerLoading: boolean;
  onOpenFixtures: () => void;
  onOpenPicks: () => void;
  /** Opens the full archive analytics for the tracked record. */
  onOpenAnalytics: () => void;
  /** Opens the full match-detail stack for one fixture. */
  onOpenFixture: (fixture: Fixture) => void;
}

/** Below this many settled picks, a hit rate or ROI is only a small sample. */
const SMALL_SAMPLE_SETTLED = 30;

/** `CAT (GMT+2) Kickoff Times` -> `CAT`; full labels stay unshortened. */
function timezoneAbbreviation(label: string): string | null {
  const match = /^([A-Z]{2,5})\b/.exec(label.trim());
  return match ? match[1] : null;
}

/** Flat-stake simulated net units for one settled ticket, or null if open. */
function ticketNetUnits(ticket: LedgerTicket): number | null {
  if (ticket.status === 'Win') {
    const returned = ticket.settledReturn ?? ticket.stake * ticket.totalOdds;
    return returned - ticket.stake;
  }
  if (ticket.status === 'Lost') return -ticket.stake;
  if (ticket.status === 'Void') return 0;
  return null;
}

function ticketPickLabel(ticket: LedgerTicket): string {
  if (ticket.legs.length === 0) return ticket.label;
  const selections = ticket.legs.map((leg) => leg.marketLabel);
  const shown = selections.slice(0, 2).join(' + ');
  return selections.length > 2
    ? `${shown} +${selections.length - 2} more`
    : shown;
}

/**
 * One row of the settled-picks digest. Repeat tracking of the same selection
 * collapses into one row: the net is a single pick's result and `picks` says
 * how many records backed it.
 */
interface SettledPickGroup {
  key: string;
  sortKey: string;
  dateIso: string;
  fixtureId: string | null;
  homeTeam: string;
  awayTeam: string;
  competition: string;
  kickoffTime: string;
  pickLabel: string;
  odds: number;
  status: SettlementStatus;
  picks: number;
  net: number;
}

type SettledFilter = 'all' | 'wins' | 'losses';
type SettledOrder = 'wins-first' | 'latest';

function isWonStatus(status: SettlementStatus): boolean {
  return status === 'Win' || status === 'Half Win';
}

function isLostStatus(status: SettlementStatus): boolean {
  return status === 'Lost' || status === 'Half Loss';
}

function settledStatusRank(status: SettlementStatus): number {
  if (isWonStatus(status)) return 0;
  if (isLostStatus(status)) return 1;
  return 2;
}

/**
 * The app's featured picks, settled. These are the picks the product actually
 * published, so the digest reads like the tracked record instead of a wall of
 * shadow-ledger research arms.
 */
function featuredSettledGroups(
  analytics: PickAnalyticsResponse | null
): SettledPickGroup[] {
  const groups = new Map<string, SettledPickGroup>();
  for (const sample of analytics?.featuredSelectionSamples ?? []) {
    const stake = sample.stake ?? 1;
    const returned =
      sample.returned ?? (sample.won ? sample.odds * stake : 0);
    const status = sample.status ?? (sample.won ? 'Win' : 'Lost');
    const pickLabel = sample.marketLabel ?? sample.key;
    const fixtureId = sample.fixtureId ?? null;
    const key = [
      sample.dateIso,
      fixtureId ?? pickLabel,
      pickLabel,
      sample.odds.toFixed(2),
      status,
    ].join('|');
    const existing = groups.get(key);
    if (existing) {
      existing.picks += 1;
      continue;
    }
    groups.set(key, {
      key,
      sortKey: sample.dateIso,
      dateIso: sample.dateIso,
      fixtureId,
      homeTeam: sample.homeTeam ?? '',
      awayTeam: sample.awayTeam ?? '',
      competition: sample.competition ?? '',
      kickoffTime: '',
      pickLabel,
      odds: sample.odds,
      status,
      picks: 1,
      net: returned - stake,
    });
  }
  return [...groups.values()];
}

/**
 * Shadow-ledger fallback for when the featured archive is unavailable. The
 * ledger records the same selection once per strategy variant, so identical
 * legs at the same date, status and price are grouped too.
 */
function ledgerSettledGroups(ledger: LedgerSummary | null): SettledPickGroup[] {
  const groups = new Map<string, SettledPickGroup>();
  for (const ticket of ledger?.recent ?? []) {
    const net = ticketNetUnits(ticket);
    if (net === null) continue;
    const legs = ticket.legs
      .map((leg) => `${leg.fixtureId}:${leg.marketId}`)
      .sort()
      .join('|');
    const key = `${ticket.dateIso}|${ticket.status}|${ticket.totalOdds.toFixed(2)}|${legs}`;
    const existing = groups.get(key);
    if (existing) {
      existing.picks += 1;
      continue;
    }
    const first = ticket.legs[0];
    groups.set(key, {
      key,
      sortKey: ticket.settledAt ?? ticket.createdAt,
      dateIso: ticket.dateIso,
      fixtureId: first?.fixtureId ?? null,
      homeTeam: first?.homeTeam ?? '',
      awayTeam: first?.awayTeam ?? '',
      competition: first?.competition ?? '',
      kickoffTime: first?.kickoffTime ?? '',
      pickLabel: ticketPickLabel(ticket),
      odds: ticket.totalOdds,
      status: ticket.status,
      picks: 1,
      net,
    });
  }
  return [...groups.values()];
}

const DASHBOARD_PICK_ACCESSORS: SortAccessors<ScoredPickRow> = {
  kickoff: (row) => row.kickoffTimestamp,
  fixture: (row) => `${row.fixture.homeTeam} ${row.fixture.awayTeam}`,
  pick: (row) => row.selectionLabel,
  odds: (row) => row.odds,
  model: (row) => row.modelProbability,
  book: (row) => row.bookProbability,
  edge: (row) => row.edgePts,
  result: (row) => row.result,
};

const DASHBOARD_PICK_SORT_CHOICES: ReadonlyArray<RecordSortChoice> = [
  { key: 'default', label: 'Strongest picks first' },
  { key: 'kickoff', label: 'Kick-off', defaultDirection: SORT_ASC },
  { key: 'fixture', label: 'Fixture', defaultDirection: SORT_ASC },
  { key: 'pick', label: 'Pick', defaultDirection: SORT_ASC },
  { key: 'odds', label: 'Odds', defaultDirection: SORT_DESC },
  { key: 'model', label: 'Model win %', defaultDirection: SORT_DESC },
  { key: 'book', label: 'Market fair %', defaultDirection: SORT_DESC },
  { key: 'edge', label: 'Edge (pp)', defaultDirection: SORT_DESC },
  { key: 'result', label: 'Result', defaultDirection: SORT_ASC },
];

export function MatchdayDashboard({
  slate,
  scoredPicks,
  modelRecord,
  analytics,
  analyticsLoading,
  ledger,
  ledgerLoading,
  onOpenFixtures,
  onOpenPicks,
  onOpenAnalytics,
  onOpenFixture,
}: MatchdayDashboardProps) {
  const [settledFilter, setSettledFilter] = useState<SettledFilter>('all');
  const [settledOrder, setSettledOrder] = useState<SettledOrder>('wins-first');
  const [pickSort, setPickSort] = useState<SortState>({
    key: null,
    direction: SORT_DESC,
  });
  const format = useOddsFormat();
  const kickoffZone = timezoneAbbreviation(slate.timezoneLabel) ?? 'CAT';

  const overview = useMemo(() => slateOverview(slate.fixtures), [slate.fixtures]);
  const qualified = countQualifiedPicks(scoredPicks);
  const qualifiedPicks = scoredPicks.filter((row) => row.qualified);
  const pickPool = qualifiedPicks.length > 0 ? qualifiedPicks : scoredPicks;
  const pickPoolLabel =
    qualifiedPicks.length > 0 ? 'strong picks' : 'assessed picks';
  // Sort the whole pool, then preview: sorting only the preview would reorder
  // eight rows instead of showing the eight rows the chosen order ranks first.
  const topPicks = sortRows(pickPool, pickSort, DASHBOARD_PICK_ACCESSORS).slice(
    0,
    8
  );

  // The tracked record covers the featured picks actually surfaced on the
  // board; the all-assessed market figure stays the labelled baseline.
  const featuredRecord = useMemo(
    () => summarisePickRecord(analytics?.featured ?? []),
    [analytics]
  );

  // Flat one-unit record for the picks shown, so the list is read with its
  // actual result rather than only its wins and losses.
  let topPickWins = 0;
  let topPickLosses = 0;
  let topPickUnits = 0;
  for (const row of topPicks) {
    if (row.result === 'Win') {
      topPickWins += 1;
      topPickUnits += row.odds - 1;
    } else if (row.result === 'Half Win') {
      topPickWins += 1;
      topPickUnits += (row.odds - 1) / 2;
    } else if (row.result === 'Lost') {
      topPickLosses += 1;
      topPickUnits -= 1;
    } else if (row.result === 'Half Loss') {
      topPickLosses += 1;
      topPickUnits -= 0.5;
    }
  }

  const dateSpan = analytics
    ? `${shortIsoDate(analytics.firstDateIso)} – ${shortIsoDate(analytics.lastDateIso)}`
    : null;

  const settledGroups = useMemo(() => {
    const featured = featuredSettledGroups(analytics);
    // Featured picks are the product's own record; the shadow ledger only
    // fills in when the featured archive has nothing to show.
    const groups = featured.length > 0 ? featured : ledgerSettledGroups(ledger);
    return [...groups].sort((a, b) => b.sortKey.localeCompare(a.sortKey));
  }, [analytics, ledger]);

  const settledRecord = useMemo(() => {
    let won = 0;
    let lost = 0;
    for (const group of settledGroups) {
      if (isWonStatus(group.status)) won += 1;
      else if (isLostStatus(group.status)) lost += 1;
    }
    return { won, lost };
  }, [settledGroups]);

  const recentSettled = useMemo(() => {
    const filtered = settledGroups.filter((group) => {
      if (settledFilter === 'wins') return isWonStatus(group.status);
      if (settledFilter === 'losses') return isLostStatus(group.status);
      return true;
    });
    return [...filtered]
      .sort((a, b) => {
        if (settledOrder === 'wins-first') {
          const byStatus =
            settledStatusRank(a.status) - settledStatusRank(b.status);
          if (byStatus !== 0) return byStatus;
        }
        return b.sortKey.localeCompare(a.sortKey);
      })
      .slice(0, 6);
  }, [settledGroups, settledFilter, settledOrder]);

  const ledgerRange =
    ledger && ledger.availableDates.length > 0
      ? `${shortIsoDate(
          ledger.availableDates[ledger.availableDates.length - 1]
        )} – ${shortIsoDate(ledger.availableDates[0])}`
      : null;

  /** A settled row opens its match detail when the fixture is known. */
  const openSettledFixture = (group: SettledPickGroup) => {
    if (!group.fixtureId) return;
    const fixture = slate.fixtures.find((entry) => entry.id === group.fixtureId);
    onOpenFixture(
      fixture ?? {
        id: group.fixtureId,
        homeTeam: group.homeTeam,
        awayTeam: group.awayTeam,
        competition: group.competition,
        country: '',
        matchDate: '',
        matchDateIso: group.dateIso,
        kickoffTime: group.kickoffTime,
        status: 'Scheduled',
        venue: '',
        formHome: '',
        formAway: '',
        tacticalSummary: '',
        recommendedPickId: '',
        hasLiveOdds: false,
        markets: [],
      }
    );
  };

  const pickSortLabel =
    pickSort.key === null
      ? 'Strongest first'
      : (DASHBOARD_PICK_SORT_CHOICES.find(
          (choice) => choice.key === pickSort.key
        )?.label ?? pickSort.key);

  const trackedDetail =
    featuredRecord.settled > 0
      ? `${fmtCount(featuredRecord.settled)} settled featured picks${
          dateSpan ? ` · ${dateSpan}` : ''
        }`
      : analyticsLoading
        ? 'Reading tracked record…'
        : analytics
          ? 'No settled featured picks yet'
          : 'Tracked record unavailable';

  const cardActionClass =
    'inline-flex items-center gap-0.5 font-semibold text-emerald-700 hover:text-emerald-800 hover:underline cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-700';

  return (
    <section aria-label="Matchday dashboard" className="flex flex-1 flex-col gap-6">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">
            Matchday Dashboard
          </h1>
          <p className="mt-0.5 text-sm text-slate-500">
            Fixtures, strongest picks and the active record at a glance.
          </p>
        </div>
        <OddsFormatToggle />
      </header>

      <div className="grid flex-1 gap-6 xl:grid-cols-[minmax(0,1fr)_21rem]">
        <div className="min-w-0 flex flex-col gap-6">
          <div className="grid gap-3 sm:grid-cols-2">
            <MetricCell
              label="Matches"
              value={fmtCount(overview.total)}
              detail={
                <span className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
                  <span>
                    {overview.leagues} leagues · {overview.finished} finished
                  </span>
                  <button
                    type="button"
                    onClick={onOpenFixtures}
                    className={cardActionClass}
                  >
                    View fixtures
                    <ArrowRight className="h-3 w-3" aria-hidden="true" />
                  </button>
                </span>
              }
            />
            <MetricCell
              label="Strong picks"
              value={fmtCount(qualified)}
              detail={
                <span className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
                  <span>{fmtCount(scoredPicks.length)} positive-edge markets</span>
                  <button
                    type="button"
                    onClick={onOpenPicks}
                    className={cardActionClass}
                  >
                    View picks
                    <ArrowRight className="h-3 w-3" aria-hidden="true" />
                  </button>
                </span>
              }
            />
          </div>

          <DeskPanel
            title="Top picks"
            subtitle={
              <>
                {pickSortLabel}
                {topPicks.length > 0 && (
                  <>
                    {' · '}
                    <span className="tabular-nums">
                      {fmtCount(topPicks.length)} of {fmtCount(pickPool.length)}{' '}
                      {pickPoolLabel} · {topPickWins}W–{topPickLosses}L ·{' '}
                      <span
                        className={
                          topPickUnits > 0
                            ? 'text-emerald-700'
                            : topPickUnits < 0
                              ? 'text-red-600'
                              : ''
                        }
                      >
                        {fmtUnits(topPickUnits)}
                      </span>
                    </span>
                  </>
                )}
              </>
            }
            actions={
              <button
                type="button"
                onClick={onOpenPicks}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-700"
              >
                All picks
                <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            }
          >
            <div className="mb-2 flex justify-end px-1">
              <RecordSortControl
                value={pickSort.key ?? 'default'}
                direction={pickSort.direction}
                choices={DASHBOARD_PICK_SORT_CHOICES}
                onChange={(key, direction) =>
                  setPickSort({
                    key: key === 'default' ? null : key,
                    direction,
                  })
                }
              />
            </div>
            <ScoredPickList
              rows={topPicks}
              kickoffZone={kickoffZone}
              ariaLabel="Picks to review: the model's strongest picks on this matchday"
              onOpenFixture={onOpenFixture}
              empty={
                <p className="rounded-xl border border-slate-200 bg-white px-4 py-6 text-sm text-slate-500">
                  No pick clears the model&apos;s strong-pick bar yet. Open
                  Fixtures for the full slate.
                </p>
              }
            />
            <p className="mt-2 flex flex-wrap items-center gap-1 text-xs leading-relaxed text-slate-600">
              Snapshot prices, not live. Strong picks clear the model&apos;s
              edge and probability floors.
              <InfoHint infoKey="archivedOdds" />
            </p>
          </DeskPanel>
        </div>

        <aside className="min-w-0 space-y-6" aria-label="Record sidebar">
          <DeskPanel
            title="Settled picks"
            subtitle={`${settledRecord.won} won · ${settledRecord.lost} lost`}
          >
            <div className="rounded-xl border border-slate-200 bg-white">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-3.5 py-2.5">
                <div
                  role="group"
                  aria-label="Filter settled picks"
                  className="flex items-center gap-1"
                >
                  {(
                    [
                      ['all', 'All'],
                      ['wins', 'Wins'],
                      ['losses', 'Losses'],
                    ] as const
                  ).map(([value, label]) => {
                    const active = settledFilter === value;
                    return (
                      <button
                        key={value}
                        type="button"
                        aria-pressed={active}
                        onClick={() => setSettledFilter(value)}
                        className={`rounded-full border px-2 py-0.5 text-[11px] font-semibold transition-colors cursor-pointer ${
                          active
                            ? 'border-emerald-300 bg-emerald-50 text-emerald-900'
                            : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
                        }`}
                      >
                        {label}
                      </button>
                    );
                  })}
                </div>
                <div
                  role="group"
                  aria-label="Order settled picks"
                  className="flex items-center gap-1 text-[11px]"
                >
                  <span className="mr-0.5 text-slate-500">Order</span>
                  {(
                    [
                      ['wins-first', 'Wins first'],
                      ['latest', 'Latest'],
                    ] as const
                  ).map(([value, label]) => {
                    const active = settledOrder === value;
                    return (
                      <button
                        key={value}
                        type="button"
                        aria-pressed={active}
                        onClick={() => setSettledOrder(value)}
                        className={`rounded-full border px-2 py-0.5 font-semibold transition-colors cursor-pointer ${
                          active
                            ? 'border-slate-300 bg-slate-100 text-slate-800'
                            : 'border-slate-200 bg-white text-slate-500 hover:bg-slate-50'
                        }`}
                      >
                        {label}
                      </button>
                    );
                  })}
                </div>
              </div>
              {recentSettled.length > 0 ? (
                <ul className="divide-y divide-slate-100">
                  {recentSettled.map((group) => {
                    const fixtureLabel =
                      group.homeTeam && group.awayTeam
                        ? `${group.homeTeam} v ${group.awayTeam}`
                        : 'Featured pick';
                    return (
                      <li
                        key={group.key}
                        className="flex items-start justify-between gap-3 px-3.5 py-2.5"
                      >
                        <div className="min-w-0 flex-1">
                          <p className="text-xs font-semibold text-slate-700">
                            {shortIsoDate(group.dateIso)} ·{' '}
                            {group.fixtureId ? (
                              <button
                                type="button"
                                onClick={() => openSettledFixture(group)}
                                title="Open match detail"
                                className="font-normal text-slate-600 underline-offset-2 hover:text-emerald-800 hover:underline cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-700"
                              >
                                {fixtureLabel}
                              </button>
                            ) : (
                              <span className="font-normal text-slate-600">
                                {fixtureLabel}
                              </span>
                            )}
                          </p>
                          <p className="mt-0.5 break-words text-xs leading-relaxed text-slate-500">
                            {group.pickLabel}
                          </p>
                          <p className="mt-0.5 text-xs text-slate-500">
                            <span className="font-medium text-slate-600">
                              Odds
                            </span>{' '}
                            <span className="font-mono tabular-nums text-slate-600">
                              {formatOddsValue(group.odds, format)}
                            </span>
                            {group.picks > 1 && (
                              <span
                                className="ml-1.5 rounded-full bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] font-semibold tabular-nums text-slate-500"
                                title={`${group.picks} tracked records backed this same selection`}
                              >
                                ×{group.picks}
                              </span>
                            )}
                          </p>
                        </div>
                        <div className="flex shrink-0 flex-col items-end gap-0.5 text-right">
                          <SettlementLabel status={group.status} past />
                          <span
                            className={`font-mono text-xs font-semibold tabular-nums ${pnlTone(group.net)}`}
                            title={
                              group.picks > 1
                                ? `One flat 1u result, repeated across ${group.picks} tracked records`
                                : undefined
                            }
                          >
                            {fmtUnits(group.net)}
                          </span>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              ) : (
                <p className="px-3.5 py-4 text-sm text-slate-500">
                  {analyticsLoading || ledgerLoading
                    ? 'Reading settled picks…'
                    : settledGroups.length > 0
                      ? settledFilter === 'wins'
                        ? 'No settled wins yet.'
                        : settledFilter === 'losses'
                          ? 'No settled losses yet.'
                          : 'No settled picks yet.'
                      : analytics || ledger
                        ? 'No settled picks yet.'
                        : 'Settled picks unavailable right now.'}
                </p>
              )}
            </div>
          </DeskPanel>

          <DeskPanel
            title={
              <span className="inline-flex items-center">
                Record
                <InfoHint infoKey="archiveRecord" />
              </span>
            }
            subtitle={trackedDetail}
            actions={
              <button
                type="button"
                onClick={onOpenAnalytics}
                className={cardActionClass}
              >
                Full analytics
                <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            }
          >
            <div className="space-y-3 rounded-xl border border-slate-200 bg-white p-4">
              <dl className="grid grid-cols-2 gap-3">
                <div className="min-w-0">
                  <dt className="text-xs font-medium text-slate-500">
                    Tracked hit rate
                  </dt>
                  <dd className="mt-0.5 font-mono text-lg font-bold tabular-nums text-slate-900">
                    {fmtPercent(featuredRecord.hitRate, 1)}
                  </dd>
                </div>
                <div className="min-w-0">
                  <dt className="text-xs font-medium text-slate-500">
                    Tracked ROI
                  </dt>
                  <dd className="mt-0.5 font-mono text-lg font-bold tabular-nums">
                    <RoiValue value={featuredRecord.roi} />
                  </dd>
                </div>
                <div className="min-w-0">
                  <dt className="text-xs font-medium text-slate-500">
                    Ledger net (1u)
                  </dt>
                  <dd
                    className={`mt-0.5 font-mono text-lg font-bold tabular-nums ${
                      ledger ? pnlTone(ledger.netPnl) : 'text-slate-500'
                    }`}
                  >
                    {ledger ? fmtUnits(ledger.netPnl) : '—'}
                  </dd>
                </div>
                <div className="min-w-0">
                  <dt className="text-xs font-medium text-slate-500">
                    Ledger ROI
                  </dt>
                  <dd className="mt-0.5 font-mono text-lg font-bold tabular-nums">
                    <RoiValue value={ledger?.roi ?? null} />
                  </dd>
                </div>
              </dl>

              {featuredRecord.settled > 0 && (
                <p className="border-t border-slate-100 pt-2.5 text-xs leading-relaxed text-slate-600">
                  Avg odds {formatOddsValue(featuredRecord.avgOdds, format)} ·
                  break-even {fmtPercent(featuredRecord.breakEvenHitRate, 1)} vs{' '}
                  {fmtPercent(featuredRecord.hitRate, 1)} actual
                  {featuredRecord.settled < SMALL_SAMPLE_SETTLED
                    ? ` · small sample (${fmtCount(featuredRecord.settled)})`
                    : ''}
                </p>
              )}
              {modelRecord.settled > 0 && (
                <p className="text-xs leading-relaxed text-slate-600">
                  All-assessed baseline: {fmtPercent(modelRecord.hitRate, 1)} hit
                  · {fmtSignedPercent(modelRecord.roi, 1)} ROI
                </p>
              )}

              {ledger ? (
                <p className="border-t border-slate-100 pt-2.5 text-xs leading-relaxed text-slate-500">
                  {fmtCount(ledger.tickets)} ledger tickets ·{' '}
                  {fmtCount(ledger.decided)} settled
                  {ledger.avgOdds > 0 && (
                    <> · avg odds {formatOddsValue(ledger.avgOdds, format)}</>
                  )}
                  {ledger.avgClv !== null && (
                    <> · avg CLV {fmtSignedPercent(ledger.avgClv, 1)}</>
                  )}
                  {ledgerRange && <> · {ledgerRange}</>}
                  <span className="mt-1 block">
                    Simulated flat 1u ledger, no real money staked.
                  </span>
                </p>
              ) : (
                <p className="border-t border-slate-100 pt-2.5 text-xs text-slate-500">
                  {ledgerLoading
                    ? 'Reading simulated ledger…'
                    : 'Simulated ledger unavailable right now.'}
                </p>
              )}
            </div>
          </DeskPanel>
        </aside>
      </div>
    </section>
  );
}
