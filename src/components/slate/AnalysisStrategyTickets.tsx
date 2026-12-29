import { useMemo, useState } from 'react';
import { Plus } from 'lucide-react';
import type { AccaLeg, Fixture, MarketOption } from '../../types/fixtures.ts';
import type { ScoredPickRow } from '../../utils/slateDesk.ts';
import {
  buildAnalysisStrategyGroups,
  type AnalysisStrategyGroup,
} from '../../utils/analysisStrategyTickets.ts';
import { fmtCount } from '../../utils/format.ts';
import { formatOddsValue } from '../../utils/oddsFormat.ts';
import { useOddsFormat } from '../ui/OddsFormat.tsx';
import { ScoredPickList } from './ScoredPickList.tsx';

interface AnalysisStrategyTicketsProps {
  /** Every scored pick on the slate; the strategy rules narrow these. */
  rows: ScoredPickRow[];
  /** Working ticket, used for the add/remove state. */
  selectedLegs: AccaLeg[];
  onToggleMarket: (fixture: Fixture, market: MarketOption) => void;
  onOpenFixture?: (fixture: Fixture) => void;
  /** When true (default), rules apply to Goals selections only. When false,
   *  rules apply to all market types using the same fair-band/edge thresholds. */
  goalsOnly?: boolean;
  /** Opens the working ticket so the user can review legs they just added. */
  onOpenTicket?: () => void;
}

interface StrategyGroupCardProps {
  group: AnalysisStrategyGroup;
  selectedByFixture: Map<string, AccaLeg>;
  onToggleMarket: (fixture: Fixture, market: MarketOption) => void;
  onOpenFixture?: (fixture: Fixture) => void;
  onOpenTicket?: () => void;
}

function StrategyGroupCard({
  group,
  selectedByFixture,
  onToggleMarket,
  onOpenFixture,
  onOpenTicket,
  goalsOnly,
}: StrategyGroupCardProps & { goalsOnly?: boolean }) {
  const format = useOddsFormat();
  const { strategy } = group;

  const itemByKey = useMemo(
    () =>
      new Map(group.rows.map((item) => [item.row.key, item] as const)),
    [group.rows]
  );

  // One leg per fixture: the group's chosen contribution is its strongest
  // eligible edge. Existing legs already matching that selection are left
  // alone; a different leg in the same match is replaced by the toggle.
  const pendingLegs = group.ticketLegs.filter(
    (row) => selectedByFixture.get(row.fixtureId)?.marketId !== row.market.id
  );
  const hasEligibleLegs = group.ticketLegs.length > 0;
  const canAdd = pendingLegs.length > 0;
  const addLabel = !hasEligibleLegs
    ? 'No eligible legs'
    : pendingLegs.length === 0
      ? 'Eligible legs in ticket'
      : `Add ${fmtCount(pendingLegs.length)} eligible ${
          pendingLegs.length === 1 ? 'leg' : 'legs'
        } to ticket`;

  const addEligibleLegs = () => {
    for (const row of pendingLegs) {
      onToggleMarket(row.fixture, row.market);
    }
  };

  const renderLeading = (row: ScoredPickRow) => {
    const item = itemByKey.get(row.key);
    const reason = item?.ticketBlockReason ?? null;
    const existing = selectedByFixture.get(row.fixtureId);
    const checked = existing?.marketId === row.market.id;
    const action = reason
      ? 'Cannot add'
      : checked
        ? 'Remove from ticket'
        : 'Add to ticket';
    return (
      <label
        className={`inline-flex items-center ${
          reason ? 'cursor-not-allowed' : 'cursor-pointer'
        }`}
        title={reason ?? action}
      >
        <input
          type="checkbox"
          checked={checked}
          disabled={reason !== null}
          onChange={() => onToggleMarket(row.fixture, row.market)}
          aria-label={`${action} ${row.fixture.homeTeam} v ${row.fixture.awayTeam}: ${row.selectionLabel}`}
          className="h-4 w-4 rounded border-slate-300 accent-emerald-700 disabled:opacity-40"
        />
      </label>
    );
  };

  const legNoun = group.ticketLegs.length === 1 ? 'leg' : 'legs';

  return (
    <section
      aria-label={`Strategy ticket: ${strategy.title}`}
      data-strategy-ticket={strategy.id}
      className="overflow-hidden rounded-xl border border-slate-200 bg-white"
    >
      <header className="flex flex-wrap items-start justify-between gap-x-4 gap-y-3 border-b border-slate-200 bg-slate-50/70 px-4 py-3.5">
        <div className="min-w-0">
          <p className="flex flex-wrap items-center gap-x-2 text-xs font-semibold uppercase tracking-wide text-emerald-800">
            <span>{strategy.roleLabel}</span>
            <span
              className="rounded-full border border-slate-200 bg-white px-1.5 py-0.5 text-[10px] normal-case tracking-normal text-slate-600"
            >
              Scope: {goalsOnly === false ? 'All markets' : 'Goals only'}
            </span>
          </p>
          <h3 className="mt-0.5 text-base font-bold text-slate-900">
            {strategy.title}
          </h3>
          <p className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-600">
            <span>
              <strong className="font-semibold text-slate-800">
                {fmtCount(group.rows.length)}
              </strong>{' '}
              qualifying
            </span>
            <span aria-hidden="true" className="text-slate-300">
              |
            </span>
            <span>
              <strong className="font-semibold text-slate-800">
                {fmtCount(group.eligibleCount)}
              </strong>{' '}
              ticket-eligible
            </span>
            {group.blockedCount > 0 && (
              <>
                <span aria-hidden="true" className="text-slate-300">
                  |
                </span>
                <span className="font-medium text-amber-700">
                  {fmtCount(group.blockedCount)} research-only
                </span>
              </>
            )}
            {group.ticketLegs.length > 0 && (
              <>
                <span aria-hidden="true" className="text-slate-300">
                  |
                </span>
                <span>
                  <strong className="font-semibold text-slate-800">
                    {fmtCount(group.ticketLegs.length)}
                  </strong>{' '}
                  {legNoun} @{' '}
                  <span className="font-mono font-semibold tabular-nums text-slate-800">
                    {formatOddsValue(group.combinedOdds, format)}
                  </span>
                </span>
              </>
            )}
          </p>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={addEligibleLegs}
            disabled={!canAdd}
            className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-emerald-700 px-3 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-emerald-800 disabled:cursor-not-allowed disabled:bg-slate-200 disabled:text-slate-500 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-700"
          >
            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
            {addLabel}
          </button>
          {onOpenTicket && (
            <button
              type="button"
              onClick={onOpenTicket}
              className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-700"
            >
              Review ticket →
            </button>
          )}
        </div>
      </header>

      {group.rows.length === 0 ? (
        <p className="px-4 py-5 text-sm text-slate-500">
          {goalsOnly ? 'No qualifying Goals picks for this strategy.' : 'No qualifying picks for this strategy.'}
        </p>
      ) : (
        <ScoredPickList
          rows={group.rows.map((item) => item.row)}
          kickoffZone="CAT"
          ariaLabel={`Qualifying picks for ${strategy.title}`}
          showFixtureHeader
          plainList
          renderLeading={renderLeading}
          onOpenFixture={onOpenFixture}
          blockedReason={(row) =>
            itemByKey.get(row.key)?.ticketBlockReason ?? null
          }
        />
      )}
    </section>
  );
}

/**
 * Two analysis-derived strategy tickets, shown on the Picks page. When
 * `goalsOnly` is true (default) the rules
 * apply to Goals selections only, matching the settled study. When false
 * the same fair-band and edge thresholds apply across all market types.
 * Every qualifying selection stays visible for research; only rows allowed
 * by the current ticket policy can be added, one leg per match.
 */
type StrategyFilters = {
  minOdds: string;
  minModelWin: string;
  minMarketFair: string;
  minEdge: string;
};

const EMPTY_FILTERS: StrategyFilters = {
  minOdds: '',
  minModelWin: '',
  minMarketFair: '',
  minEdge: '',
};

function parseNum(value: string): number | null {
  const t = value.trim();
  if (!t) return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
}

function matchesFilters(row: ScoredPickRow, filters: StrategyFilters): boolean {
  const minOdds = parseNum(filters.minOdds);
  if (minOdds !== null && row.odds < minOdds) return false;

  const minModelWin = parseNum(filters.minModelWin);
  if (minModelWin !== null && (row.modelProbability === null || row.modelProbability < minModelWin)) return false;

  const minMarketFair = parseNum(filters.minMarketFair);
  if (minMarketFair !== null && (row.bookProbability === null || row.bookProbability < minMarketFair)) return false;

  const minEdge = parseNum(filters.minEdge);
  if (minEdge !== null && (row.edgePts === null || row.edgePts < minEdge)) return false;

  return true;
}

export function AnalysisStrategyTickets({
  rows,
  selectedLegs,
  onToggleMarket,
  onOpenFixture,
  onOpenTicket,
  goalsOnly = true,
}: AnalysisStrategyTicketsProps) {
  const [filters, setFilters] = useState<StrategyFilters>(EMPTY_FILTERS);
  const [showFilters, setShowFilters] = useState(false);

  const filteredRows = useMemo(
    () => rows.filter((row) => matchesFilters(row, filters)),
    [rows, filters]
  );
  const groups = useMemo(() => buildAnalysisStrategyGroups(filteredRows, goalsOnly), [filteredRows, goalsOnly]);
  const qualifiedMatchCount = useMemo(
    () => new Set(filteredRows.map((row) => row.fixtureId)).size,
    [filteredRows]
  );

  const selectedByFixture = useMemo(() => {
    const map = new Map<string, AccaLeg>();
    for (const leg of selectedLegs) map.set(leg.fixtureId, leg);
    return map;
  }, [selectedLegs]);

  const modeLabel = goalsOnly ? 'Goals analysis' : 'All-markets analysis';
  const activeFilterCount = Object.values(filters).filter((v) => v.trim() !== '').length;

  const setFilter = <K extends keyof StrategyFilters>(key: K, value: StrategyFilters[K]) => {
    setFilters((prev) => ({ ...prev, [key]: value }));
  };

  return (
    <section
      aria-label={goalsOnly ? 'Goals analysis strategy tickets' : 'Analysis Strategy Tickets'}
      data-analysis-strategy-tickets
      className="space-y-4"
    >
      <div className="rounded-xl border border-slate-200 bg-white px-4 py-3.5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <p className="text-xs font-semibold uppercase tracking-wide text-emerald-800">
              {modeLabel}
            </p>
            <h2 className="mt-0.5 text-lg font-bold text-slate-900">
              Strategy Tickets
            </h2>
            <p className="mt-1 max-w-4xl text-xs leading-relaxed text-slate-600">
              {goalsOnly
                ? 'Market scope: Goals only. Fair % is the de-vigged market probability; edge is model minus fair in percentage points.'
                : 'Market scope: All markets — the settled-study fair-band and edge thresholds are applied to every market family. Fair % is the de-vigged market probability; edge is model minus fair in percentage points.'}{' '}
              Research-only rows stay visible but cannot be added.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setShowFilters((v) => !v)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-700"
              aria-expanded={showFilters}
              aria-controls="analysis-strategy-filters"
            >
              {showFilters ? 'Hide filters' : 'Filter picks'}
              {activeFilterCount > 0 && (
                <span className="rounded-full bg-emerald-100 px-1.5 py-0.5 text-[11px] font-bold text-emerald-800">
                  {activeFilterCount}
                </span>
              )}
            </button>
            <span className="inline-flex items-center rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-xs font-semibold text-emerald-800">
              {fmtCount(qualifiedMatchCount)} {qualifiedMatchCount === 1 ? 'match' : 'matches'} qualifying
            </span>
          </div>
        </div>

        {showFilters && (
          <div id="analysis-strategy-filters" className="mt-4 grid grid-cols-2 gap-3 border-t border-slate-200 pt-4 sm:grid-cols-3 xl:grid-cols-5">
            <label className="block text-xs font-medium text-slate-600">
              Min decimal odds
              <input type="number" step="0.01" value={filters.minOdds} onChange={(e) => setFilter('minOdds', e.target.value)} className="mt-1 h-9 w-full rounded-lg border border-slate-200 px-2 text-sm text-slate-800" />
            </label>
            <label className="block text-xs font-medium text-slate-600">
              Min model win %
              <input type="number" step="0.1" value={filters.minModelWin} onChange={(e) => setFilter('minModelWin', e.target.value)} className="mt-1 h-9 w-full rounded-lg border border-slate-200 px-2 text-sm text-slate-800" />
            </label>
            <label className="block text-xs font-medium text-slate-600">
              Min market fair %
              <input type="number" step="0.1" value={filters.minMarketFair} onChange={(e) => setFilter('minMarketFair', e.target.value)} className="mt-1 h-9 w-full rounded-lg border border-slate-200 px-2 text-sm text-slate-800" />
            </label>
            <label className="block text-xs font-medium text-slate-600">
              Min edge (pp)
              <input type="number" step="0.1" value={filters.minEdge} onChange={(e) => setFilter('minEdge', e.target.value)} className="mt-1 h-9 w-full rounded-lg border border-slate-200 px-2 text-sm text-slate-800" />
            </label>
            <div className="flex items-end">
              <button
                type="button"
                onClick={() => setFilters(EMPTY_FILTERS)}
                className="h-9 w-full rounded-lg border border-slate-200 px-3 text-sm font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                Clear filters
              </button>
            </div>
          </div>
        )}

        {activeFilterCount > 0 && (
          <p className="mt-3 text-xs text-slate-500">
            Showing {fmtCount(qualifiedMatchCount)} of {fmtCount(new Set(rows.map((r) => r.fixtureId)).size)} matches · {fmtCount(filteredRows.length)} of {fmtCount(rows.length)} picks matching filters.
          </p>
        )}
      </div>

      {groups.map((group) => (
        <StrategyGroupCard
          key={group.strategy.id}
          group={group}
          selectedByFixture={selectedByFixture}
          onToggleMarket={onToggleMarket}
          onOpenFixture={onOpenFixture}
          onOpenTicket={onOpenTicket}
          goalsOnly={goalsOnly}
        />
      ))}
    </section>
  );
}
