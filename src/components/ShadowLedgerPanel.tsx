import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BarChart3, Filter, RefreshCw } from 'lucide-react';
import { DatePickerControl } from './DatePickerControl.tsx';
import type { LedgerBreakdownRow, LedgerSummary } from '../types/ledger.ts';
import { apiFetch } from '../utils/api.ts';
import {
  fmtCount,
  fmtPercent,
  fmtSignedPercent,
} from '../utils/format.ts';
import { formatOddsValue } from '../utils/oddsFormat.ts';
import {
  SORT_ASC,
  SORT_DESC,
  sortRows,
  type SortAccessors,
  type SortState,
} from '../utils/tableSort.ts';
import { pnlTone } from '../utils/uiTone.ts';
import { simulatedLedgerNote } from '../utils/researchCopy.ts';
import {
  selectShadowRoiShortlist,
  SHADOW_ROI_SHORTLIST,
} from '../utils/shadowRoiFilter.ts';
import { DataStatus } from './ui/DataStatus.tsx';
import { InfoHint } from './ui/DataCard.tsx';
import { OddsFormatToggle, useOddsFormat } from './ui/OddsFormat.tsx';
import {
  RecordField,
  RecordList,
  RecordRow,
  RecordSortControl,
  type RecordSortChoice,
} from './ui/RecordList.tsx';
import { EmptyState } from './ui/States.tsx';
import { recordLabel } from './performance/format.ts';

const SHORTLIST_RULE =
  `ROI ≥ ${SHADOW_ROI_SHORTLIST.minRoiPct}% · ` +
  `Hit ≥ ${SHADOW_ROI_SHORTLIST.minHitPct}% · ` +
  `CLV ≥ ${SHADOW_ROI_SHORTLIST.minAvgClvPct}%`;

function SummaryItem({
  label,
  value,
  detail,
  tone = 'text-slate-900',
  infoKey,
}: {
  label: string;
  value: string;
  detail: string;
  tone?: string;
  infoKey?: string;
}) {
  return (
    <div className="flex items-baseline gap-1.5" title={detail}>
      <dt className="text-xs font-semibold uppercase tracking-wide text-slate-500">
        {label}
        {infoKey && <InfoHint infoKey={infoKey} />}
      </dt>
      <dd className={`font-mono text-sm font-bold tabular-nums ${tone}`}>{value}</dd>
    </div>
  );
}

const VARIANT_ACCESSORS: SortAccessors<LedgerBreakdownRow> = {
  label: (row) => row.label,
  tickets: (row) => row.tickets,
  record: (row) => recordLabel(row.won, row.lost, row.voided),
  hitRate: (row) => row.hitRate,
  breakEven: (row) => row.breakEvenHitRate,
  roi: (row) => row.roi,
  avgClv: (row) => row.avgClv,
  avgOdds: (row) => row.avgOdds,
};

const VARIANT_SORT_CHOICES: ReadonlyArray<RecordSortChoice> = [
  { key: 'roi', label: 'ROI', defaultDirection: SORT_DESC },
  { key: 'label', label: 'Variant', defaultDirection: SORT_ASC },
  { key: 'tickets', label: 'Tickets', defaultDirection: SORT_DESC },
  { key: 'record', label: 'Record (W-L-V)', defaultDirection: SORT_DESC },
  { key: 'hitRate', label: 'Hit rate', defaultDirection: SORT_DESC },
  { key: 'breakEven', label: 'Break-even', defaultDirection: SORT_DESC },
  { key: 'avgClv', label: 'Avg CLV', defaultDirection: SORT_DESC },
  { key: 'avgOdds', label: 'Avg odds', defaultDirection: SORT_DESC },
];

/**
 * Server-side record of the engine's own tickets.
 *
 * This is deliberately separate from the user's saved tickets: it includes every
 * strategy and leg budget, whether the user saved it or not, so the numbers
 * cannot be cherry-picked after the fact.
 */
export function ShadowLedgerPanel({ className = '' }: { className?: string }) {
  const format = useOddsFormat();
  const [summary, setSummary] = useState<LedgerSummary | null>(null);
  const [selectedDateIso, setSelectedDateIso] = useState('');
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [shortlistOnly, setShortlistOnly] = useState(true);
  const requestIdRef = useRef(0);
  const [variantSort, setVariantSort] = useState<SortState>({
    key: 'roi',
    direction: SORT_DESC,
  });
  const shortlistedVariants = useMemo(
    () => (summary ? selectShadowRoiShortlist(summary.byVariant) : []),
    [summary]
  );
  const sortedVariants = sortRows(
    shortlistOnly
      ? shortlistedVariants
      : (summary?.byVariant ?? []),
    variantSort,
    VARIANT_ACCESSORS
  );

  const load = useCallback(async () => {
    const requestId = ++requestIdRef.current;
    setIsLoading(true);
    setError(null);
    try {
      const query = selectedDateIso
        ? `?dateIso=${encodeURIComponent(selectedDateIso)}`
        : '';
      const next = await apiFetch<LedgerSummary>(`/api/ledger/summary${query}`);
      if (requestId !== requestIdRef.current) return;
      setSummary(next);
    } catch (err) {
      if (requestId !== requestIdRef.current) return;
      setError(
        err instanceof Error ? err.message : 'Could not load the simulated ledger.'
      );
    } finally {
      if (requestId === requestIdRef.current) setIsLoading(false);
    }
  }, [selectedDateIso]);

  useEffect(() => {
    // A new day invalidates the old scorecard; keep the loading state honest.
    setSummary(null);
    void load();
  }, [load]);

  const dateRange =
    summary && summary.availableDates.length > 0
      ? `${summary.availableDates[summary.availableDates.length - 1]} – ${
          summary.availableDates[0]
        }`
      : null;

  return (
    <section
      aria-label="Simulated ticket ledger"
      className={`rounded-xl border border-slate-200 bg-white overflow-hidden ${className}`.trim()}
    >
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-200 px-4 py-3">
        <div>
          <h2 className="flex items-center gap-1.5 text-sm font-bold uppercase tracking-wide text-slate-600">
            <BarChart3 className="h-4 w-4" aria-hidden="true" />
            Simulated ticket ledger
          </h2>
          <p className="mt-0.5 text-sm text-slate-600">
            Every ticket the model would have built, recorded as a simulated
            tracked pick. {simulatedLedgerNote()} Only prices recorded before
            kickoff are used; tickets the value gate would not recommend stay
            in the ledger so the gate itself can be graded. This is a research
            record, not betting advice.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <OddsFormatToggle />
          <button
            type="button"
            onClick={() => void load()}
            disabled={isLoading}
            aria-label="Refresh ledger"
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-sm font-semibold text-slate-700 transition-colors hover:bg-slate-50 disabled:opacity-60 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-700"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${isLoading ? 'animate-spin' : ''}`}
              aria-hidden="true"
            />
            <span>{isLoading ? 'Refreshing…' : 'Refresh ledger'}</span>
          </button>
        </div>
      </div>

      {error && (
        <div className="flex items-center justify-between gap-3 border-b border-amber-200 bg-amber-50 px-4 py-2.5 text-sm text-amber-800">
          <span>{error}</span>
          <button
            type="button"
            onClick={() => void load()}
            className="font-semibold underline whitespace-nowrap cursor-pointer"
          >
            Retry
          </button>
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-slate-50/60 px-4 py-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1.5">
            <span className="text-sm font-semibold text-slate-700">
              Ledger matchday
            </span>
            <DatePickerControl
              value={selectedDateIso}
              onChange={setSelectedDateIso}
              label="Simulated ledger matchday"
              variant="field"
              size="sm"
              allowEmpty
            />
          </div>
          <button
            type="button"
            onClick={() => setSelectedDateIso('')}
            disabled={!selectedDateIso}
            className="h-8 px-2.5 text-sm font-semibold text-slate-700 bg-white border border-slate-200 rounded-lg transition-colors hover:bg-slate-50 disabled:opacity-50 cursor-pointer"
          >
            All days
          </button>
          <span className="text-xs text-slate-600 font-mono tabular-nums">
            {selectedDateIso
              ? `Scoped to ${selectedDateIso}`
              : `Inception to date${
                  summary
                    ? ` · ${fmtCount(summary.availableDates.length)} days recorded`
                    : ''
                }${dateRange ? ` · ${dateRange}` : ''}`}
          </span>
        </div>
        {summary && summary.availableDates.length > 0 && (
          <label className="flex items-center gap-1.5 text-xs text-slate-500">
            Recorded days
            <select
              value={selectedDateIso}
              onChange={(event) => setSelectedDateIso(event.target.value)}
              aria-label="Days with ledger tickets"
              className="h-8 max-w-[11rem] px-2 text-sm font-mono text-slate-800 bg-white border border-slate-200 rounded-lg tabular-nums focus:outline-none focus:ring-2 focus:ring-emerald-700/20 focus:border-emerald-700 cursor-pointer"
            >
              <option value="">All days</option>
              {selectedDateIso &&
                !summary.availableDates.includes(selectedDateIso) && (
                  <option value={selectedDateIso}>
                    {selectedDateIso} (no tickets)
                  </option>
                )}
              {summary.availableDates.map((dateIso) => (
                <option key={dateIso} value={dateIso}>
                  {dateIso}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>

      {!summary ? (
        <div className="px-4 py-8 text-center text-sm text-slate-600">
          {isLoading ? 'Reading the ledger…' : 'No ledger data yet.'}
        </div>
      ) : selectedDateIso && summary.tickets === 0 ? (
        <EmptyState
          className="!border-0"
          title={`No tracked picks for ${selectedDateIso}`}
          description="Pick another matchday or return to the inception-to-date scorecard."
          action={
            <button
              type="button"
              onClick={() => setSelectedDateIso('')}
              className="font-semibold text-emerald-700 underline cursor-pointer"
            >
              Show all days
            </button>
          }
        />
      ) : summary.tickets === 0 ? (
        <EmptyState
          className="!border-0"
          title="No tracked picks recorded yet"
          description="Open a matchday with scheduled fixtures. Every strategy and leg budget is recorded automatically."
        />
      ) : (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-emerald-100 bg-emerald-50/40 px-4 py-2.5">
            <label
              className="flex flex-wrap items-center gap-2 text-sm text-slate-700 cursor-pointer"
              title="Monitoring aid only — small samples mean this is not a betting signal."
            >
              <input
                type="checkbox"
                checked={shortlistOnly}
                onChange={(event) => setShortlistOnly(event.target.checked)}
                className="accent-emerald-700"
              />
              <Filter className="h-3.5 w-3.5 text-emerald-700" aria-hidden="true" />
              <span className="font-semibold">Positive-ROI shortlist</span>
              <span className="font-mono text-xs text-slate-500">
                {SHORTLIST_RULE}
              </span>
            </label>
            <span className="text-xs text-slate-500 font-mono tabular-nums">
              {shortlistOnly
                ? `${fmtCount(shortlistedVariants.length)} of ${fmtCount(summary.byVariant.length)} variants`
                : `Showing all ${fmtCount(summary.byVariant.length)} variants`}
            </span>
          </div>

          <div className="px-4 py-3">
            <DataStatus
              source="Settled simulated ledger"
              capturedAt={summary.updatedAt}
            />
          </div>

          <div className="px-3 pb-3">
            <dl className="flex flex-wrap items-center gap-x-5 gap-y-2 rounded-lg border border-emerald-100 bg-emerald-50/40 px-3 py-2.5">
              <SummaryItem
                label="Record"
                value={recordLabel(summary.won, summary.lost, summary.voided)}
                detail={`${fmtCount(summary.tickets)} tickets · ${fmtCount(
                  summary.decided
                )} decided · ${fmtCount(
                  summary.live + summary.pending
                )} open (${fmtCount(summary.pending)} pending)`}
              />
              <SummaryItem
                label="Hit rate"
                value={fmtPercent(summary.hitRate)}
                detail={`${fmtCount(summary.decided)} decided tickets`}
              />
              <SummaryItem
                label="Break-even"
                value={fmtPercent(summary.breakEvenHitRate)}
                detail={`Needed at ${formatOddsValue(
                  summary.avgOdds > 0 ? summary.avgOdds : null,
                  format
                )} avg odds`}
              />
              <SummaryItem
                label="Avg odds"
                value={formatOddsValue(
                  summary.avgOdds > 0 ? summary.avgOdds : null,
                  format
                )}
                detail="Stake-weighted average odds of decided tickets"
              />
              <SummaryItem
                label="ROI"
                value={fmtSignedPercent(summary.roi)}
                detail="Flat 1u stake · voids excluded"
                tone={summary.roi === null ? 'text-slate-600' : pnlTone(summary.roi)}
                infoKey="roi"
              />
              <SummaryItem
                label="Avg CLV"
                value={fmtSignedPercent(summary.avgClv)}
                detail="Recorded price vs closing"
                tone={summary.avgClv === null ? 'text-slate-600' : pnlTone(summary.avgClv)}
                infoKey="clv"
              />
            </dl>
          </div>

          <div className="space-y-2 border-t border-slate-200 px-3 py-3">
            <div className="flex flex-wrap items-center justify-between gap-2 px-1">
              <p className="text-xs font-semibold text-slate-700">
                Performance by strategy variant
              </p>
              <RecordSortControl
                value={variantSort.key ?? 'roi'}
                direction={variantSort.direction}
                choices={VARIANT_SORT_CHOICES}
                onChange={(key, direction) => setVariantSort({ key, direction })}
              />
            </div>
            {sortedVariants.length === 0 ? (
              <div className="rounded-xl border border-slate-200 bg-white px-4 py-8 text-center text-sm text-slate-500">
                No variant currently meets {SHORTLIST_RULE}.
                {shortlistOnly && (
                  <button
                    type="button"
                    onClick={() => setShortlistOnly(false)}
                    className="ml-1 font-semibold text-emerald-700 underline cursor-pointer"
                  >
                    Show all variants
                  </button>
                )}
              </div>
            ) : (
              <RecordList ariaLabel="Simulated ledger performance by strategy variant">
                {sortedVariants.map((row) => (
                  <RecordRow key={row.key} data-variant-row>
                    <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1">
                      <p className="min-w-0 break-words font-semibold text-slate-800">
                        {row.label}
                      </p>
                      <span
                        className={`font-mono text-sm font-semibold tabular-nums ${
                          row.roi === null ? 'text-slate-600' : pnlTone(row.roi)
                        }`}
                      >
                        {fmtSignedPercent(row.roi)}
                      </span>
                    </div>
                    <dl className="mt-2 grid grid-cols-2 gap-x-4 gap-y-2 sm:grid-cols-3 xl:grid-cols-6">
                      <RecordField label="Tickets">
                        <span className="font-mono text-xs tabular-nums text-slate-700">
                          {fmtCount(row.tickets)}
                        </span>
                      </RecordField>
                      <RecordField label="Record (W-L-V)">
                        <span className="font-mono text-xs tabular-nums text-slate-700">
                          {recordLabel(row.won, row.lost, row.voided)}
                        </span>
                      </RecordField>
                      <RecordField label="Hit rate">
                        <span className="font-mono text-xs font-semibold tabular-nums text-slate-800">
                          {fmtPercent(row.hitRate)}
                        </span>
                      </RecordField>
                      <RecordField label="Break-even">
                        <span className="font-mono text-xs tabular-nums text-slate-700">
                          {fmtPercent(row.breakEvenHitRate)}
                        </span>
                      </RecordField>
                      <RecordField label="Avg CLV">
                        <span
                          className={`font-mono text-xs tabular-nums ${
                            row.avgClv === null
                              ? 'text-slate-600'
                              : pnlTone(row.avgClv)
                          }`}
                        >
                          {fmtSignedPercent(row.avgClv)}
                        </span>
                      </RecordField>
                      <RecordField label="Avg odds">
                        <span className="font-mono text-xs tabular-nums text-slate-700">
                          {formatOddsValue(
                            row.avgOdds > 0 ? row.avgOdds : null,
                            format
                          )}
                        </span>
                      </RecordField>
                    </dl>
                  </RecordRow>
                ))}
              </RecordList>
            )}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 bg-slate-50/70 px-4 py-2.5 text-xs text-slate-600">
            <span>
              {summary.byPriceQuality
                .map((row) => `${row.label}: ${fmtCount(row.tickets)}`)
                .join(' · ')}
            </span>
            <span className="font-mono tabular-nums">
              {summary.dateIso ? `${summary.dateIso} · ` : 'All days · '}
              Updated{' '}
              {new Date(summary.updatedAt).toLocaleString('en-GB', {
                dateStyle: 'medium',
                timeStyle: 'short',
                timeZone: 'Africa/Blantyre',
              })}
            </span>
          </div>
        </>
      )}
    </section>
  );
}
