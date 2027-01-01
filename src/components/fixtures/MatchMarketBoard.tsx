import { useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import type { FrameworkStatus } from '../../framework/config.ts';
import type { MarketOption } from '../../types/fixtures.ts';
import type { MarketBoardRow } from '../../utils/matchMarketBoard.ts';
import { fmtFixed, fmtSignedPercent } from '../../utils/format.ts';
import { formatOddsValue } from '../../utils/oddsFormat.ts';
import {
  SORT_DESC,
  makeSortHandler,
  sortRows,
  type SortState,
} from '../../utils/tableSort.ts';
import { SettlementLabel } from '../SettlementLabel.tsx';
import { SortableTh } from '../SortableTh.tsx';
import { ConfidenceBadge, FrameworkBadge } from '../slate/deskShared.tsx';
import { useOddsFormat } from '../ui/OddsFormat.tsx';
import { apiFetch } from '../../utils/api.ts';

type BoardFilter = 'all' | 'picks' | 'goals' | 'result' | 'btts';

const FILTER_LABELS: Record<BoardFilter, string> = {
  all: 'All markets',
  picks: 'Model picks',
  goals: 'Goals',
  result: 'Match result',
  btts: 'BTTS',
};

const STATUS_BADGE_LABEL: Record<FrameworkStatus, string> = {
  QUALIFIED: 'Model pick',
  CONDITIONAL_REVIEW: 'Needs a look',
  SCREEN_ONLY: 'Info only',
  REJECTED: 'Not recommended',
  INSUFFICIENT_DATA: 'No rating',
};

function pct(value: number | null): string {
  return value === null || !Number.isFinite(value)
    ? '—'
    : `${(value * 100).toFixed(1)}%`;
}

function points(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return '—';
  return fmtFixed(value, 1, { sign: true });
}

function edgeTone(value: number | null): string {
  if (value === null) return 'text-slate-400';
  if (value > 0) return 'text-emerald-700';
  if (value < 0) return 'text-amber-700';
  return 'text-slate-600';
}

function evTone(value: number | null): string {
  if (value === null) return 'text-slate-400';
  if (value > 0) return 'text-emerald-700';
  if (value < 0) return 'text-amber-700';
  return 'text-slate-600';
}

function ProbabilityBar({
  value,
  tone,
  label,
}: {
  value: number | null;
  tone: 'model' | 'book';
  label: string;
}) {
  const width =
    value === null || !Number.isFinite(value)
      ? 0
      : Math.min(100, Math.max(0, value * 100));
  return (
    <span
      className="block h-1.5 overflow-hidden rounded-full bg-slate-200"
      role="img"
      aria-label={`${label} ${pct(value)}`}
    >
      <span
        className={`block h-full rounded-full ${
          tone === 'model' ? 'bg-emerald-600' : 'bg-slate-400'
        }`}
        style={{ width: `${width}%` }}
      />
    </span>
  );
}

function matchesFilter(row: MarketBoardRow, filter: BoardFilter): boolean {
  switch (filter) {
    case 'all':
      return true;
    case 'picks':
      return row.isPick;
    case 'goals':
      return row.marketType === 'Goals';
    case 'btts':
      return row.marketType === 'BTTS';
    case 'result':
      return (
        row.marketType === '1X2' ||
        row.marketType === 'Double Chance' ||
        row.marketType === 'Draw No Bet'
      );
  }
}

export interface MatchMarketBoardProps {
  rows: MarketBoardRow[];
  /** Omit to render the board read-only. */
  onToggleMarket?: (market: MarketOption) => void;
  title?: string;
  subtitle?: ReactNode;
  emptyMessage?: string;
  /** Read-only match context: bookmaker margin for the priced book. */
  marginPct?: number | null;
  benchmarkBook?: string | null;
  /** Enables odds-movement mini-history fetch. */
  fixtureId?: string;
  /** Extra per-market why/why-not notes from verdict advice. */
  whyNotByMarketId?: Record<string, { why: string[]; whyNot: string[] }>;
}

/**
 * One market table for a match: price, model vs fair, edge, expected return,
 * confidence and result. When `onToggleMarket` is supplied, each row gets an
 * explicit Add/Remove control instead of a hidden radio replacement.
 */
export function MatchMarketBoard({
  rows,
  onToggleMarket,
  title = 'Market board',
  subtitle,
  emptyMessage = 'No priced markets are available for this match.',
  marginPct = null,
  benchmarkBook = null,
  fixtureId,
  whyNotByMarketId,
}: MatchMarketBoardProps) {
  const format = useOddsFormat();
  const [filter, setFilter] = useState<BoardFilter>('all');
  const [sort, setSort] = useState<SortState>({
    key: 'edge',
    direction: SORT_DESC,
  });
  const [announcement, setAnnouncement] = useState('');
  const [moveOpenId, setMoveOpenId] = useState<string | null>(null);
  const [movePoints, setMovePoints] = useState<Record<string, Array<{ odds: number; capturedAt: string }>>>({});
  const [moveLoading, setMoveLoading] = useState<string | null>(null);
  const [whyOpenId, setWhyOpenId] = useState<string | null>(null);
  const onSort = makeSortHandler(setSort, SORT_DESC);

  const filters = useMemo(() => {
    const counts: Record<BoardFilter, number> = {
      all: rows.length,
      picks: rows.filter((row) => matchesFilter(row, 'picks')).length,
      goals: rows.filter((row) => matchesFilter(row, 'goals')).length,
      result: rows.filter((row) => matchesFilter(row, 'result')).length,
      btts: rows.filter((row) => matchesFilter(row, 'btts')).length,
    };
    return (Object.keys(FILTER_LABELS) as BoardFilter[]).filter(
      (id) => id === 'all' || counts[id] > 0
    ).map((id) => ({ id, label: FILTER_LABELS[id], count: counts[id] }));
  }, [rows]);

  const visibleRows = useMemo(() => {
    const filtered = rows.filter((row) => matchesFilter(row, filter));
    return sortRows(filtered, sort, {
      label: (row) => row.label,
      odds: (row) => row.odds,
      model: (row) => row.pModel,
      fair: (row) => row.pFair,
      edge: (row) => row.edgePts,
      ev: (row) => row.ev,
      result: (row) => row.settlement,
    });
  }, [rows, filter, sort]);

  const showResult = rows.some((row) => row.settlement !== 'Pending');
  const showAction = Boolean(onToggleMarket);
  const selectableCount = rows.filter((row) => !row.blockedReason).length;

  const handleToggle = (row: MarketBoardRow) => {
    if (!row.market || !onToggleMarket) return;
    if (row.blockedReason && !row.inTicket) return;
    onToggleMarket(row.market);
    setAnnouncement(
      row.inTicket
        ? `${row.label} removed from the ticket.`
        : `${row.label} added to the ticket.`
    );
  };

  return (
    <section aria-label="Market board" className="space-y-2 border-t border-slate-200 pt-4">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <h3 className="text-sm font-semibold text-slate-900">{title}</h3>
        <span className="text-xs text-slate-500">
          {onToggleMarket
            ? `${selectableCount} addable of ${rows.length} markets`
            : `${rows.length} ${rows.length === 1 ? 'market' : 'markets'}`}
        </span>
      </div>
      {subtitle && <p className="text-xs leading-relaxed text-slate-500">{subtitle}</p>}
      {typeof marginPct === 'number' && Number.isFinite(marginPct) && (
        <p className="text-xs text-slate-500">
          <span className="inline-flex flex-wrap items-center gap-1.5 rounded-full border border-slate-300 bg-white px-2.5 py-0.5 font-semibold uppercase tracking-wide text-slate-700">
            <span className="font-normal normal-case tracking-normal text-slate-500">
              Book margin
            </span>
            <span className="font-mono tabular-nums">
              {marginPct.toFixed(2)}%
            </span>
            {benchmarkBook && (
              <span className="font-normal normal-case tracking-normal text-slate-500">
                · {benchmarkBook}
              </span>
            )}
          </span>
        </p>
      )}

      {rows.length === 0 ? (
        <p className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-500">
          {emptyMessage}
        </p>
      ) : (
        <>
          {filters.length > 1 && (
            <div
              role="group"
              aria-label="Filter markets"
              className="flex flex-wrap items-center gap-1.5"
            >
              {filters.map((item) => {
                const active = filter === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setFilter(item.id)}
                    className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-xs font-semibold transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-700 ${
                      active
                        ? 'border-slate-900 bg-slate-900 text-white'
                        : 'border-slate-200 bg-white text-slate-600 hover:border-slate-300 hover:text-slate-900'
                    }`}
                  >
                    {item.label}
                    <span
                      className={`font-mono tabular-nums ${
                        active ? 'text-slate-200' : 'text-slate-400'
                      }`}
                    >
                      {item.count}
                    </span>
                  </button>
                );
              })}
            </div>
          )}

          <div className="overflow-x-auto rounded-lg border border-slate-200">
            <table className="w-full border-collapse text-left text-sm">
              <caption className="sr-only">
                Match market board with price, model probability, market fair
                probability, edge, expected return and result
              </caption>
              <thead className="bg-slate-50">
                <tr className="border-b border-slate-200 text-slate-500">
                  <SortableTh
                    label="Selection"
                    columnKey="label"
                    sort={sort}
                    onSort={onSort}
                    className="min-w-[13rem] px-3 py-1 font-medium"
                  />
                  <SortableTh
                    label="Price"
                    columnKey="odds"
                    sort={sort}
                    onSort={onSort}
                    defaultDirection={SORT_DESC}
                    align="right"
                    className="whitespace-nowrap px-3 py-1 font-medium"
                  />
                  <SortableTh
                    label="Model / Market"
                    columnKey="model"
                    sort={sort}
                    onSort={onSort}
                    defaultDirection={SORT_DESC}
                    className="min-w-[11rem] px-3 py-1 font-medium"
                    title="Model probability compared with the de-vigged market fair probability"
                  />
                  <SortableTh
                    label="Edge (pp)"
                    columnKey="edge"
                    sort={sort}
                    onSort={onSort}
                    defaultDirection={SORT_DESC}
                    align="right"
                    className="whitespace-nowrap px-3 py-1 font-medium"
                  />
                  <SortableTh
                    label="EV"
                    columnKey="ev"
                    sort={sort}
                    onSort={onSort}
                    defaultDirection={SORT_DESC}
                    align="right"
                    className="whitespace-nowrap px-3 py-1 font-medium"
                    title="Expected return per unit staked: model probability × odds − 1"
                  />
                  <th scope="col" className="whitespace-nowrap px-3 py-2 text-right text-sm font-medium" title="Recent odds movement from snapshots">Move</th>
                  {showResult && (
                    <SortableTh
                      label="Result"
                      columnKey="result"
                      sort={sort}
                      onSort={onSort}
                      className="whitespace-nowrap px-3 py-1 font-medium"
                    />
                  )}
                  {showAction && (
                    <th
                      scope="col"
                      className="whitespace-nowrap px-3 py-2 text-right text-sm font-medium"
                    >
                      Ticket
                    </th>
                  )}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200/80">
                {visibleRows.map((row) => {
                  const locked = Boolean(row.blockedReason) && !row.inTicket;
                  return (
                    <tr
                      key={row.marketId}
                      className={row.inTicket ? 'bg-emerald-50/70' : undefined}
                    >
                      <td className="px-3 py-2 align-top">
                        <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1">
                          <span
                            data-market-label
                            className="font-medium text-slate-800"
                          >
                            {row.label}
                          </span>
                          {row.isPersonalPick && (
                            <span className="inline-flex items-center rounded-full border border-emerald-300 bg-emerald-50 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-emerald-800">
                              Your pick
                            </span>
                          )}
                          {row.isPick && (
                            <FrameworkBadge
                              status={row.frameworkStatus ?? 'QUALIFIED'}
                              label={
                                row.frameworkStatus
                                  ? STATUS_BADGE_LABEL[row.frameworkStatus]
                                  : 'Model pick'
                              }
                            />
                          )}
                          {row.inTicket && (
                            <span className="inline-flex items-center rounded-full border border-emerald-300 bg-white px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-emerald-800">
                              In ticket
                            </span>
                          )}
                          <button type="button" className="text-[10px] text-slate-500 underline cursor-pointer" onClick={() => setWhyOpenId(whyOpenId === row.marketId ? null : row.marketId)}>{whyOpenId === row.marketId ? 'Hide why' : 'Why?'}</button>
                        </div>
                        {whyOpenId === row.marketId && (
                          <div className="mt-1 rounded border border-slate-200 bg-slate-50 p-2 text-[11px] text-slate-700 space-y-0.5">
                            {whyNotByMarketId?.[row.marketId]?.why?.length ? <div className="text-emerald-700">• Why: {whyNotByMarketId[row.marketId].why.join(' · ')}</div> : null}
                            {whyNotByMarketId?.[row.marketId]?.whyNot?.length ? <div className="text-amber-700">• Why not: {whyNotByMarketId[row.marketId].whyNot.join(' · ')}</div> : null}
                            {row.edgePts != null && row.edgePts <= 0 && <div>• No positive edge ({row.edgePts.toFixed(1)}pp).</div>}
                            {row.ev != null && row.ev <= 0 && <div>• Non-positive EV ({(row.ev * 100).toFixed(1)}%).</div>}
                            {!row.pModel && <div>• Missing model probability.</div>}
                            {!row.pFair && <div>• Missing fair probability.</div>}
                            {row.reasonCodes?.length ? row.reasonCodes.map((c) => <div key={String(c)}>• {String(c).replace(/_/g, ' ').toLowerCase()}.</div>) : null}
                            {row.oddsMovePct != null && Math.abs(row.oddsMovePct) >= 5 && <div>• Odds moved {row.oddsMovePct > 0 ? '+' : ''}{row.oddsMovePct.toFixed(1)}% ({row.oddsMoveLabel ?? 'snapshot'}).</div>}
                            {row.frameworkStatus && row.frameworkStatus !== 'QUALIFIED' && <div>• Framework status: {row.frameworkStatus.toLowerCase()}.</div>}
                            {(!row.reasonCodes?.length && (row.edgePts ?? 0) > 0 && (row.ev ?? 0) > 0 && !whyNotByMarketId?.[row.marketId]?.whyNot?.length) && <div>• No blocking reason from stored fields; still confirm freshness and stake size.</div>}
                          </div>
                        )}
                        <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-slate-500">
                          <span>{row.marketType}</span>
                          {row.confidence && (
                            <span className="origin-left scale-90">
                              <ConfidenceBadge confidence={row.confidence} />
                            </span>
                          )}
                          {row.featuredSource && (
                            <span className="rounded border border-emerald-200 bg-emerald-50 px-1 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-emerald-800">
                              {row.featuredSource}
                            </span>
                          )}
                        </div>
                        {locked && row.blockedReason && (
                          <p className="mt-1 text-[11px] leading-snug text-amber-700">
                            {row.blockedReason}
                          </p>
                        )}
                      </td>
                      <td className="whitespace-nowrap px-3 py-2 text-right align-top font-mono font-semibold tabular-nums text-slate-900">
                        {formatOddsValue(row.odds, format)}
                      </td>
                      <td className="px-3 py-2 align-top">
                        <div className="flex items-center gap-2">
                          <div className="w-14 shrink-0 space-y-0.5">
                            <ProbabilityBar
                              value={row.pModel}
                              tone="model"
                              label="Model probability"
                            />
                            <ProbabilityBar
                              value={row.pFair}
                              tone="book"
                              label="Market fair probability"
                            />
                          </div>
                          <span className="whitespace-nowrap font-mono text-xs tabular-nums text-slate-700">
                            {pct(row.pModel)}
                            <span className="px-1 text-slate-400">/</span>
                            <span className="text-slate-500">{pct(row.pFair)}</span>
                          </span>
                        </div>
                      </td>
                      <td
                        className={`whitespace-nowrap px-3 py-2 text-right align-top font-mono font-semibold tabular-nums ${edgeTone(row.edgePts)}`}
                      >
                        {points(row.edgePts)}
                      </td>
                      <td
                        className={`whitespace-nowrap px-3 py-2 text-right align-top font-mono font-semibold tabular-nums ${evTone(row.ev)}`}
                      >
                        {row.ev === null
                          ? '—'
                          : fmtSignedPercent(row.ev * 100, 1)}
                      </td>
                      <td className="whitespace-nowrap px-3 py-2 text-right align-top text-xs tabular-nums">
                        {row.oddsMovePct == null ? <span className="text-slate-400">—</span> : (
                          <button
                            type="button"
                            className="text-right cursor-pointer hover:underline"
                            onClick={async () => {
                              if (moveOpenId === row.marketId) { setMoveOpenId(null); return; }
                              setMoveOpenId(row.marketId);
                              if (!fixtureId || movePoints[row.marketId]) return;
                              setMoveLoading(row.marketId);
                              try {
                                const res = await apiFetch<{ points: Array<{ odds: number; capturedAt: string }> }>(`/api/fixtures/odds-movement?fixtureId=${encodeURIComponent(fixtureId)}&marketId=${encodeURIComponent(row.marketId)}`);
                                setMovePoints((prev) => ({ ...prev, [row.marketId]: res.points ?? [] }));
                              } catch {
                                setMovePoints((prev) => ({ ...prev, [row.marketId]: [] }));
                              } finally {
                                setMoveLoading(null);
                              }
                            }}
                            title="Show odds movement history"
                          >
                            <span className={row.oddsMovePct < 0 ? 'text-amber-700 font-semibold' : row.oddsMovePct > 0 ? 'text-emerald-700 font-semibold' : 'text-slate-500'}>
                              {row.oddsMovePct > 0 ? '+' : ''}{row.oddsMovePct.toFixed(1)}%
                              {row.oddsMoveLabel ? <span className="block text-[10px] font-normal text-slate-500">{row.oddsMoveLabel}</span> : null}
                            </span>
                          </button>
                        )}
                        {moveOpenId === row.marketId && (
                          <div className="mt-1 rounded border border-slate-200 bg-slate-50 p-1 text-[10px] text-slate-600 whitespace-normal min-w-[140px]">
                            {moveLoading === row.marketId ? 'Loading…' : (movePoints[row.marketId]?.length ? movePoints[row.marketId].slice(-6).map((p) => `${new Date(p.capturedAt).toLocaleString()} ${p.odds.toFixed(2)}`).join(' | ') : 'No snapshot history.')}
                          </div>
                        )}
                      </td>
                      {showResult && (
                        <td className="whitespace-nowrap px-3 py-2 align-top">
                          <SettlementLabel status={row.settlement} past />
                        </td>
                      )}
                      {showAction && (
                        <td className="whitespace-nowrap px-3 py-2 text-right align-top">
                          <button
                            type="button"
                            disabled={locked}
                            onClick={() => handleToggle(row)}
                            aria-label={
                              row.inTicket
                                ? `Remove ${row.label} from ticket`
                                : `Add ${row.label} to ticket`
                            }
                            title={
                              row.blockedReason ??
                              (row.inTicket
                                ? 'Remove this market from the ticket'
                                : 'Add this market to the ticket')
                            }
                            className={`rounded-lg border px-2.5 py-1.5 text-xs font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-700 ${
                              locked
                                ? 'cursor-not-allowed border-slate-200 bg-slate-50 text-slate-400'
                                : row.inTicket
                                  ? 'cursor-pointer border-emerald-300 bg-white text-emerald-800 hover:bg-emerald-50'
                                  : 'cursor-pointer border-emerald-700 bg-emerald-700 text-white hover:bg-emerald-800'
                            }`}
                          >
                            {locked
                              ? 'Unavailable'
                              : row.inTicket
                                ? 'Remove'
                                : 'Add to ticket'}
                          </button>
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <p className="sr-only" role="status" aria-live="polite">
            {announcement}
          </p>
        </>
      )}
    </section>
  );
}
