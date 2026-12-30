import type { ReactNode } from 'react';
import { AlertTriangle, ArrowRight, RefreshCw, Wand2 } from 'lucide-react';
import {
  fmtCount,
  fmtOdds,
  fmtPercent,
  fmtShortDate,
  fmtSignedPercent,
} from '../../utils/format.ts';
import { FEATURED_SOURCE_TONE } from '../../utils/featuredPickLabels.ts';
import { frameworkStatusLabel } from '../../utils/frameworkCopy.ts';
import {
  researchCopy,
  simulatedLedgerNote,
} from '../../utils/researchCopy.ts';
import { frameworkTone } from '../../utils/uiTone.ts';
import {
  SORT_ASC,
  SORT_DESC,
  type SortDirection,
  type SortState,
} from '../../utils/tableSort.ts';
import type {
  QualifiedPickRow,
  QualifiedPicksResponse,
  RoiAccaResponse,
} from '../../types/analytics.ts';
import { DataStatus } from '../ui/DataStatus.tsx';
import { InfoHint, MetricCard, MetricGrid } from '../ui/DataCard.tsx';
import { PageHeader } from '../ui/PageHeader.tsx';
import { DataTable, type DataTableColumn } from '../ui/DataTable.tsx';
import { FilterChip } from '../ui/Filters.tsx';
import { MarketLabelText } from '../ui/MarketLabel.tsx';
import { EmptyState, InlineLoading } from '../ui/States.tsx';
import { SettlementLabel } from '../SettlementLabel.tsx';
import { SortableTh } from '../SortableTh.tsx';
import { useMatchDetail } from '../fixtures/MatchDetailProvider.tsx';

export type PickFilter = 'all' | 'qualified' | 'promoted';

export const PICK_FILTER_OPTIONS: ReadonlyArray<{
  id: PickFilter;
  label: string;
}> = [
  { id: 'all', label: 'All cards' },
  { id: 'qualified', label: 'Qualified only' },
  { id: 'promoted', label: 'Promoted only' },
];

export const SOURCE_LABELS: Record<string, string> = {
  angle: 'Model angle',
  cover: 'Alternative cover',
  note: 'Research note',
};

const ROI_STATUS_LABEL: Record<string, string> = {
  promoted: 'Promoted',
  watch: 'Monitoring',
  demoted: 'Demoted',
  retired: 'Retired',
  untracked: 'Untracked',
};

export const POSITIVE_ROI_SECTIONS = [
  { id: 'today', label: "Today's qualifying picks" },
  { id: 'overview', label: 'Registry overview' },
  { id: 'table', label: 'Pick audit' },
  { id: 'combination-roi', label: 'Study evidence' },
] as const;

export type PositiveRoiSectionId =
  (typeof POSITIVE_ROI_SECTIONS)[number]['id'];

/** Unknown or stale deep links land on the overview page. */
export function resolvePositiveRoiSection(
  value: string | undefined,
  fallback: PositiveRoiSectionId = 'overview'
): PositiveRoiSectionId {
  return POSITIVE_ROI_SECTIONS.some((section) => section.id === value)
    ? (value as PositiveRoiSectionId)
    : fallback;
}

interface PositiveRoiSectionNavProps {
  activeId: PositiveRoiSectionId;
  onSelect: (id: PositiveRoiSectionId) => void;
}

const PRIMARY_SECTION_IDS = new Set<PositiveRoiSectionId>(['today']);
const RESEARCH_SECTIONS = POSITIVE_ROI_SECTIONS.filter(
  (section) => !PRIMARY_SECTION_IDS.has(section.id)
);
const PRIMARY_SECTIONS = POSITIVE_ROI_SECTIONS.filter((section) =>
  PRIMARY_SECTION_IDS.has(section.id)
);

export function PositiveRoiSectionNav({
  activeId,
  onSelect,
}: PositiveRoiSectionNavProps) {
  const researchActive = !PRIMARY_SECTION_IDS.has(activeId);
  return (
    <nav aria-label="Qualifying reads pages" className="border-b border-slate-200">
      <div className="flex flex-wrap items-end gap-x-4 gap-y-2">
        <div className="-mb-px flex flex-wrap gap-1">
          {PRIMARY_SECTIONS.map((item) => {
            const active = item.id === activeId;
            return (
              <button
                key={item.id}
                type="button"
                aria-current={active ? 'page' : undefined}
                onClick={() => onSelect(item.id)}
                className={`inline-flex min-h-11 items-center rounded-t-lg border-b-2 px-3 py-2 text-sm font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-700 cursor-pointer ${
                  active
                    ? 'border-emerald-700 bg-emerald-50 text-emerald-800'
                    : 'border-transparent text-slate-600 hover:bg-slate-50 hover:text-slate-800'
                }`}
              >
                {item.label}
              </button>
            );
          })}
        </div>
        <div className="-mb-px flex flex-wrap items-center gap-1">
          <span className="px-1 text-xs font-semibold uppercase tracking-wide text-slate-400">
            Research evidence
          </span>
          {RESEARCH_SECTIONS.map((item) => {
            const active = item.id === activeId;
            return (
              <button
                key={item.id}
                type="button"
                aria-current={active ? 'page' : undefined}
                onClick={() => onSelect(item.id)}
                className={`inline-flex min-h-11 items-center rounded-t-lg border-b-2 px-3 py-2 text-sm font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-700 cursor-pointer ${
                  active
                    ? 'border-slate-700 bg-slate-50 text-slate-900'
                    : 'border-transparent text-slate-500 hover:bg-slate-50 hover:text-slate-700'
                }`}
              >
                {item.label}
              </button>
            );
          })}
        </div>
      </div>
      {!researchActive ? (
        <p className="pb-2 pt-1 text-xs text-slate-500">
          Use Research evidence tabs for registry audit and historical study details. They are descriptive, not betting instructions.
        </p>
      ) : null}
    </nav>
  );
}

interface PositiveRoiOverviewProps {
  displayDate: string;
  qualified: QualifiedPicksResponse | null;
  promotedCount: number;
  registrySnapshot: string | null;
  loading: boolean;
  building: boolean;
  onRefresh: () => void;
  onGoToSlate: () => void;
}

/** Research scope framing, provenance and the four headline counts. */
export function PositiveRoiOverview({
  displayDate,
  qualified,
  promotedCount,
  registrySnapshot,
  loading,
  building,
  onRefresh,
  onGoToSlate,
}: PositiveRoiOverviewProps) {
  return (
    <section id="overview" className="scroll-mt-16 space-y-4" aria-labelledby="roi-overview-title">
      <PageHeader
        eyebrow={`${displayDate} · Prematch, flat stake`}
        title={<span id="roi-overview-title">Registry overview</span>}
        scope="research"
        description="Audit view of which cards were promoted by the registry and why others were withheld. This is research evidence, not a betting recommendation."
        actions={
          <>
            <button
              type="button"
              onClick={onRefresh}
              disabled={loading || building}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-sm font-semibold text-slate-800 bg-white border border-slate-200 hover:bg-slate-50 disabled:opacity-50 rounded-lg transition-colors cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
              Refresh
            </button>
            <button
              type="button"
              onClick={onGoToSlate}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-sm font-medium text-slate-700 hover:text-slate-900 transition-colors cursor-pointer"
            >
              Open Matchday Slate
              <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
          </>
        }
      />

      <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm leading-relaxed text-amber-900 flex gap-2.5">
        <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
        <p>
          <span className="font-semibold">{researchCopy.notRecommendation}</span>{' '}
          Promoted legs must also clear the framework gate; capped at five legs and may
          stop short of 5.00 rather than pad. Margins compound with every leg.{' '}
          <InfoHint infoKey="clv" /> {simulatedLedgerNote()}
        </p>
      </div>

      <DataStatus
        source="ROI promotion registry · daily snapshot"
        mode="Research · simulated only"
        capturedAt={registrySnapshot}
      />

      <MetricGrid>
        <MetricCard label="Promoted selections" value={fmtCount(promotedCount)} />
        <MetricCard
          label="Qualified on this slate"
          value={fmtCount(qualified?.eligibleCount ?? 0)}
          tone="text-emerald-700"
          infoKey="roi"
        />
        <MetricCard
          label="Cards considered"
          value={fmtCount(qualified?.rows.length ?? 0)}
        />
        <MetricCard
          label="Registry snapshot"
          value={fmtShortDate(registrySnapshot)}
          detail={registrySnapshot ?? 'No snapshot yet'}
        />
      </MetricGrid>
    </section>
  );
}

interface ResearchTicketCardProps {
  ticket: RoiAccaResponse | null;
  canGenerate: boolean;
  onGenerate: () => void;
}

/** Generated shadow accumulator, with a card-first table on phones. */
export function ResearchTicketCard({
  ticket,
  canGenerate,
  onGenerate,
}: ResearchTicketCardProps) {
  const { openFixture } = useMatchDetail();

  /** The research ticket knows its matchday; legs fill the rest of the shell. */
  const openLegDetail = (leg: (NonNullable<RoiAccaResponse>['legs'])[number]) => {
    openFixture?.({
      id: leg.fixtureId,
      homeTeam: leg.homeTeam,
      awayTeam: leg.awayTeam,
      competition: leg.competition,
      country: '',
      matchDate: leg.matchDate ?? '',
      matchDateIso: ticket?.dateIso ?? '',
      kickoffTime: leg.kickoffTime,
      status: 'Scheduled',
      venue: '',
      formHome: '',
      formAway: '',
      tacticalSummary: '',
      recommendedPickId: '',
      hasLiveOdds: false,
      markets: [],
    });
  };

  if (!ticket) {
    return (
      <section id="cards" className="scroll-mt-16" aria-label="Research accumulator">
        <EmptyState
          title="No shadow ticket simulated"
          description="Simulate a shadow accumulator from promoted, framework-qualified markets for research tracking only. It is capped at five legs and is never placed with a bookmaker."
          action={
            <button
              type="button"
              onClick={onGenerate}
              disabled={!canGenerate}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-50 cursor-pointer"
            >
              <Wand2 className="h-3.5 w-3.5" aria-hidden="true" />
              Simulate 5.00+ shadow ticket
            </button>
          }
        />
      </section>
    );
  }

  // Sorting is view-only: the source leg order stays intact for the shadow ticket.
  const legColumns: ReadonlyArray<DataTableColumn<(typeof ticket.legs)[number]>> = [
    {
      key: 'fixture',
      header: 'Fixture',
      cell: (leg) =>
        openFixture ? (
          <button
            type="button"
            onClick={() => openLegDetail(leg)}
            title="Open match detail"
            className="text-left font-semibold text-slate-900 underline-offset-2 hover:text-emerald-800 hover:underline cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-700"
          >
            {leg.homeTeam} vs {leg.awayTeam}
          </button>
        ) : (
          <span className="font-semibold text-slate-900">
            {leg.homeTeam} vs {leg.awayTeam}
          </span>
        ),
      sortValue: (leg) => `${leg.homeTeam} vs ${leg.awayTeam}`,
      priority: 'primary',
    },
    {
      key: 'selection',
      header: 'Selection',
      cell: (leg) => (
        <MarketLabelText label={leg.marketLabel} marketType={leg.marketType} />
      ),
      sortValue: (leg) => leg.marketLabel,
      priority: 'primary',
    },
    {
      key: 'odds',
      header: 'Odds',
      cell: (leg) => fmtOdds(leg.odds),
      align: 'right',
      sortValue: (leg) => leg.odds,
      defaultSortDirection: SORT_DESC,
      priority: 'secondary',
    },
  ];

  return (
    <section
      id="cards"
      className="scroll-mt-16 space-y-2"
      aria-label="Research accumulator"
    >
      <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
        <div className="px-4 py-3 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-0.5">
            <p className="text-sm font-semibold text-slate-900">
              Research accumulator · {ticket.legs.length} legs ·{' '}
              <span className="font-mono">{fmtOdds(ticket.totalOdds)}</span> odds
            </p>
            <p className="text-xs text-slate-500">
              {ticket.targetReached
                ? '5.00 target reached using promoted markets only.'
                : `Target not reached with ${ticket.maxLegs} promoted legs; left short rather than padding.`}{' '}
              Fair chance {fmtPercent(ticket.economics.fairChance)} vs break-even{' '}
              {fmtPercent(ticket.economics.breakEvenChance)} · expected ROI{' '}
              {fmtSignedPercent(ticket.economics.expectedRoi)}.
            </p>
          </div>
          <span className="px-2 py-1 text-xs font-semibold text-amber-800 bg-amber-50 border border-amber-200 rounded">
            SHADOW ONLY · NOT RECOMMENDED
          </span>
        </div>
        <DataTable
          columns={legColumns}
          rows={ticket.legs}
          rowKey={(leg) => `${leg.fixtureId}:${leg.marketId}`}
          caption="Legs of the generated research accumulator"
          compact
          minWidth="min-w-[520px]"
          renderCard={(leg) => (
            <div className="rounded-xl border border-slate-200 bg-white p-3 flex items-start justify-between gap-3">
              <div>
                {openFixture ? (
                  <button
                    type="button"
                    onClick={() => openLegDetail(leg)}
                    title="Open match detail"
                    className="text-left text-sm font-semibold text-slate-900 underline-offset-2 hover:text-emerald-800 hover:underline cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-700"
                  >
                    {leg.homeTeam} vs {leg.awayTeam}
                  </button>
                ) : (
                  <p className="text-sm font-semibold text-slate-900">
                    {leg.homeTeam} vs {leg.awayTeam}
                  </p>
                )}
                <p className="text-sm">
                  <MarketLabelText
                    label={leg.marketLabel}
                    marketType={leg.marketType}
                  />
                </p>
              </div>
              <p className="font-mono text-sm tabular-nums text-slate-700">
                {fmtOdds(leg.odds)}
              </p>
            </div>
          )}
        />
        <p className="px-4 py-3 text-xs leading-relaxed text-amber-900 bg-amber-50 border-t border-amber-200">
          {ticket.riskWarning} {simulatedLedgerNote(ticket.stake)}
        </p>
      </div>
    </section>
  );
}

interface QualifiedPicksTableProps {
  rows: QualifiedPickRow[];
  /** Matchday the rows belong to, used to open their match detail. */
  dateIso: string;
  pickFilter: PickFilter;
  onPickFilterChange: (filter: PickFilter) => void;
  filterCounts: Record<PickFilter, number>;
  sort: SortState;
  onSort: (key: string, defaultDirection?: SortDirection) => void;
  loading: boolean;
}

/** Sortable promotion table with priority columns and mobile cards. */
export function QualifiedPicksTable({
  rows,
  dateIso,
  pickFilter,
  onPickFilterChange,
  filterCounts,
  sort,
  onSort,
  loading,
}: QualifiedPicksTableProps) {
  const { openFixture } = useMatchDetail();

  /** Rows carry the card, not the fixture; the archive fills the rest in. */
  const openRowDetail = (row: QualifiedPickRow) => {
    openFixture?.({
      id: row.fixtureId,
      homeTeam: row.homeTeam,
      awayTeam: row.awayTeam,
      competition: row.competition,
      country: '',
      matchDate: row.kickoffCat,
      matchDateIso: dateIso,
      kickoffTime: row.kickoffCat,
      kickoffTimestamp: row.kickoffTimestamp ?? undefined,
      status: 'Scheduled',
      venue: '',
      formHome: '',
      formAway: '',
      tacticalSummary: '',
      recommendedPickId: '',
      hasLiveOdds: false,
      markets: [],
    });
  };
  const sortHeader = (
    label: string,
    columnKey: string,
    align: 'left' | 'right' = 'left',
    defaultDirection: SortDirection = SORT_ASC
  ) => (
    <SortableTh
      bare
      label={label}
      columnKey={columnKey}
      sort={sort}
      onSort={onSort}
      defaultDirection={defaultDirection}
      align={align}
      className="font-semibold"
    />
  );

  const columns: ReadonlyArray<DataTableColumn<QualifiedPickRow>> = [
    {
      key: 'fixture',
      header: sortHeader('Fixture', 'fixture'),
      cell: (row) => (
        <div>
          {openFixture ? (
            <button
              type="button"
              onClick={() => openRowDetail(row)}
              title="Open match detail"
              className="text-left font-semibold text-slate-900 underline-offset-2 hover:text-emerald-800 hover:underline cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-700"
            >
              {row.homeTeam} vs {row.awayTeam}
            </button>
          ) : (
            <p className="font-semibold text-slate-900">
              {row.homeTeam} vs {row.awayTeam}
            </p>
          )}
          <p className="text-xs text-slate-500">{row.competition}</p>
        </div>
      ),
      priority: 'primary',
    },
    {
      key: 'selection',
      header: sortHeader('Market', 'selection'),
      cell: (row) => (
        <MarketLabelText
          label={row.selectionLabel}
          marketType={row.marketType}
        />
      ),
      priority: 'primary',
    },
    {
      key: 'odds',
      header: sortHeader('Odds', 'odds', 'right', SORT_DESC),
      cell: (row) => <span className="font-mono tabular-nums">{fmtOdds(row.odds)}</span>,
      align: 'right',
      priority: 'primary',
    },
    {
      key: 'roi',
      header: sortHeader('Track record', 'roi', 'right', SORT_DESC),
      cell: (row) => (
        <span className="font-mono text-xs tabular-nums text-slate-700">
          <span className="font-semibold text-slate-900">{fmtSignedPercent(row.roi)}</span>
          <span className="block text-slate-500">{fmtCount(row.settled)} settled</span>
        </span>
      ),
      align: 'right',
      priority: 'secondary',
    },
    {
      key: 'result',
      header: sortHeader('Result', 'result', 'left', SORT_DESC),
      cell: (row) => <SettlementLabel status={row.result ?? 'Pending'} />,
      priority: 'secondary',
    },
    {
      key: 'status',
      header: sortHeader('Status', 'status', 'left', SORT_DESC),
      cell: (row) => (
        <span
          className={`px-2 py-0.5 text-xs font-semibold rounded ${
            row.status === 'promoted'
              ? 'bg-emerald-100 text-emerald-800'
              : row.status === 'watch'
                ? 'bg-amber-100 text-amber-800'
                : 'bg-slate-100 text-slate-600'
          }`}
        >
          {ROI_STATUS_LABEL[row.status] ?? 'Untracked'}
        </span>
      ),
      priority: 'primary',
    },
  ];

  return (
    <section id="table" className="scroll-mt-16 space-y-2" aria-labelledby="qualified-table-title">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-white px-4 py-2">
        <div role="group" aria-label="Filter qualified picks" className="flex flex-wrap items-center gap-1">
          {PICK_FILTER_OPTIONS.map((option) => (
            <FilterChip
              key={option.id}
              label={option.label}
              count={filterCounts[option.id]}
              active={pickFilter === option.id}
              onClick={() => onPickFilterChange(option.id)}
              tone={option.id === 'qualified' ? 'angle' : 'neutral'}
              ariaLabel={`Filter: ${option.label}`}
            />
          ))}
        </div>
        {loading && <InlineLoading label="Loading research cards…" />}
      </div>

      <h2 id="qualified-table-title" className="sr-only">
        Pick audit table
      </h2>
      <DataTable
        columns={columns}
        rows={rows}
        rowKey={(row) => `${row.fixtureId}:${row.source}:${row.marketId}`}
        caption="Promotion status and research economics for every considered card"
        minWidth="min-w-[760px]"
        compact
        details={(row) => (
          <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-xs sm:grid-cols-3">
            <div>
              <dt className="text-slate-500">Kickoff</dt>
              <dd className="font-mono text-slate-700">{row.kickoffCat}</dd>
            </div>
            <div>
              <dt className="text-slate-500">Card</dt>
              <dd className="text-slate-700">{SOURCE_LABELS[row.source] ?? row.source}</dd>
            </div>
            <div>
              <dt className="text-slate-500">ROI (95% CI)</dt>
              <dd className="font-mono text-slate-700">
                {fmtSignedPercent(row.roi)}{' '}
                <span className="text-slate-500">
                  ({row.roiCiLow === null || row.roiCiHigh === null ? '—' : `${fmtPercent(row.roiCiLow)}..${fmtPercent(row.roiCiHigh)}`})
                </span>
              </dd>
            </div>
            <div>
              <dt className="text-slate-500">Settled</dt>
              <dd className="font-mono text-slate-700">{fmtCount(row.settled)}</dd>
            </div>
            <div>
              <dt className="text-slate-500">Framework</dt>
              <dd className="text-slate-700">
                {row.frameworkStatus ? frameworkStatusLabel(row.frameworkStatus) : 'Not assessed'}
                {typeof row.frameworkEdge === 'number' ? ` · ${fmtPercent(row.frameworkEdge * 100)} edge` : ''}
              </dd>
            </div>
            <div className="col-span-2 sm:col-span-3">
              <dt className="text-slate-500">Reason</dt>
              <dd className="text-slate-700">{row.reason}</dd>
            </div>
          </dl>
        )}
        empty={
          <EmptyState
            title={
              pickFilter === 'qualified'
                ? 'No cards on this slate qualified for the acca'
                : pickFilter === 'promoted'
                  ? 'No cards on this slate are promoted'
                  : 'No cards on this slate yet'
            }
            description="Refresh after matchdays settle, or show all cards to review the full slate."
            action={
              pickFilter !== 'all' ? (
                <button
                  type="button"
                  onClick={() => onPickFilterChange('all')}
                  className="text-sm font-semibold text-emerald-700 underline cursor-pointer"
                >
                  Show all cards
                </button>
              ) : undefined
            }
          />
        }
        renderCard={(row) => (
          <div className="space-y-2 rounded-xl border border-slate-200 bg-white p-3">
            <div className="flex items-start justify-between gap-3">
              <div>
                {openFixture ? (
                  <button
                    type="button"
                    onClick={() => openRowDetail(row)}
                    title="Open match detail"
                    className="text-left text-sm font-semibold text-slate-900 underline-offset-2 hover:text-emerald-800 hover:underline cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-700"
                  >
                    {row.homeTeam} vs {row.awayTeam}
                  </button>
                ) : (
                  <p className="text-sm font-semibold text-slate-900">
                    {row.homeTeam} vs {row.awayTeam}
                  </p>
                )}
                <p className="text-xs text-slate-500">
                  <span
                    className={`rounded border px-1 py-0.5 font-semibold ${
                      FEATURED_SOURCE_TONE[row.source]
                    }`}
                  >
                    {SOURCE_LABELS[row.source] ?? row.source}
                  </span>{' '}
                  · {row.kickoffCat}
                </p>
              </div>
              <div className="text-right">
                <p className="font-mono text-sm font-bold text-slate-800">
                  {fmtOdds(row.odds)}
                </p>
                <p className="font-mono text-sm text-slate-600">
                  {fmtSignedPercent(row.roi)}
                </p>
              </div>
            </div>
            <p className="text-sm">
              <MarketLabelText
                label={row.selectionLabel}
                marketType={row.marketType}
              />
            </p>
            <dl className="grid grid-cols-2 gap-x-3 gap-y-1 text-xs text-slate-500">
              <div>
                <dt className="inline">CI: </dt>
                <dd className="inline font-mono text-slate-700">
                  {row.roiCiLow === null || row.roiCiHigh === null
                    ? '—'
                    : `${fmtPercent(row.roiCiLow)}..${fmtPercent(row.roiCiHigh)}`}
                </dd>
              </div>
              <div>
                <dt className="inline">Settled: </dt>
                <dd className="inline font-mono text-slate-700">
                  {fmtCount(row.settled)}
                </dd>
              </div>
              <div>
                <dt className="inline">Result: </dt>
                <dd className="inline">
                  <SettlementLabel status={row.result ?? 'Pending'} />
                </dd>
              </div>
              <div>
                <dt className="inline">Status: </dt>
                <dd className="inline font-semibold text-slate-700">
                  {row.status}
                </dd>
              </div>
            </dl>
            <FrameworkCell row={row} />
            <p className="text-xs text-slate-600">{row.reason}</p>
          </div>
        )}
      />
    </section>
  );
}

function FrameworkCell({ row }: { row: QualifiedPickRow }): ReactNode {
  if (!row.frameworkStatus) {
    return <span className="text-xs text-slate-600">Not assessed</span>;
  }
  return (
    <>
      <span
        className={`inline-block border rounded px-2 py-0.5 text-xs font-semibold ${frameworkTone(
          row.frameworkStatus
        )}`}
      >
        {frameworkStatusLabel(row.frameworkStatus)}
      </span>
      <span className="block text-xs text-slate-500 mt-0.5">
        {row.frameworkConfidence ?? '—'}
        {typeof row.frameworkEdge === 'number'
          ? ` · ${fmtPercent(row.frameworkEdge * 100)} edge`
          : ''}
      </span>
    </>
  );
}
