import { useMemo, useState } from 'react';
import type { SavedTicket } from '../types/fixtures.ts';
import type { SlipOrigin } from '../utils/ticketNaming.ts';
import { SLIP_ORIGIN_LABELS, originFromTicketName } from '../utils/ticketNaming.ts';
import type { SlipActivityData } from '../utils/slipActivity.ts';
import {
  applyFlatStake,
  buildDailyPerformance,
  buildOddsBandPerformance,
  buildSlipAnalytics,
  slipNetPnl,
} from '../utils/slipAnalytics.ts';
import {
  PERFORMANCE_STAKE_DEFAULT,
  loadPerformanceStake,
  parsePerformanceStake,
  savePerformanceStake,
} from '../utils/performanceStake.ts';
import { fmtSignedPercent, fmtUnits } from '../utils/format.ts';
import { pnlTone } from '../utils/uiTone.ts';
import { DataCard } from './ui/DataCard.tsx';
import { SlipPerformancePanel } from './SlipPerformancePanel.tsx';
import { RecentActivityList } from './tickets/RecentActivityList.tsx';
import { EmptyState } from './ui/States.tsx';

interface SavedPerformanceViewProps {
  savedTickets: SavedTicket[];
  /** Settlement projection built once by the Saved Tickets page. */
  activity: SlipActivityData;
  /** CAT calendar date, used for "Today"/"Yesterday" labels. */
  todayDate: string;
  /** Matchday selected in the date bar, whose group opens by default. */
  selectedDate: string;
  onGoToSlate: () => void;
}

const RECENT_LIMIT = 12;

/**
 * Performance section of the Saved Tickets page.
 *
 * Everything here comes from the slips this user saved. It is intentionally
 * separate from the global Shadow Ticket Ledger (the engine's append-only
 * proof), and shares its settlement math with the slip archive through the
 * activity projection the parent builds, so the two never disagree. This is
 * the only surface that renders the full performance breakdown.
 */
export function SavedPerformanceView({
  savedTickets,
  activity,
  todayDate,
  selectedDate,
  onGoToSlate,
}: SavedPerformanceViewProps) {
  const { settlements, performanceRows, marketTypes } = activity;
  const [stakeInput, setStakeInput] = useState(() =>
    String(loadPerformanceStake())
  );
  const effectiveStake =
    parsePerformanceStake(stakeInput) ?? PERFORMANCE_STAKE_DEFAULT;

  // Performance always uses the manually entered flat stake (default 5,000),
  // independent of any per-ticket stake stored in the archive.
  const performanceRowsAtStake = useMemo(
    () => applyFlatStake(performanceRows, effectiveStake),
    [performanceRows, effectiveStake]
  );
  const analytics = useMemo(
    () => buildSlipAnalytics(performanceRowsAtStake),
    [performanceRowsAtStake]
  );
  const daily = useMemo(
    () => buildDailyPerformance(performanceRowsAtStake),
    [performanceRowsAtStake]
  );
  const oddsBands = useMemo(
    () => buildOddsBandPerformance(performanceRowsAtStake),
    [performanceRowsAtStake]
  );
  const performanceRowsById = useMemo(
    () => new Map(performanceRowsAtStake.map((row) => [row.id, row])),
    [performanceRowsAtStake]
  );

  const handleStakeInputChange = (value: string) => {
    setStakeInput(value);
    const parsed = parsePerformanceStake(value);
    if (parsed !== null) savePerformanceStake(parsed);
  };

  const handleStakeInputBlur = () => {
    if (parsePerformanceStake(stakeInput) === null) {
      setStakeInput(String(PERFORMANCE_STAKE_DEFAULT));
      savePerformanceStake(PERFORMANCE_STAKE_DEFAULT);
    }
  };

  const recent = useMemo(
    () =>
      [...savedTickets]
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .slice(0, RECENT_LIMIT)
        .map((ticket) => ({
          ticket,
          status: settlements.get(ticket.id)?.settlement.status ?? 'Pending',
        })),
    [savedTickets, settlements]
  );

  const byOrigin = useMemo(() => {
    const rows = new Map<SlipOrigin, { origin: SlipOrigin; saved: number; settled: number; wins: number; profitUnits: number; staked: number }>();
    for (const ticket of savedTickets) {
      const origin = (originFromTicketName(ticket.name) ?? 'manual') as SlipOrigin;
      const row = rows.get(origin) ?? { origin, saved: 0, settled: 0, wins: 0, profitUnits: 0, staked: 0 };
      row.saved += 1;
      const entry = performanceRowsById.get(ticket.id);
      if (entry && entry.status !== 'Pending') {
        row.settled += 1;
        if (entry.status === 'Win') row.wins += 1;
        if (entry.status === 'Win' || entry.status === 'Lost') {
          row.staked += entry.stake;
          row.profitUnits += slipNetPnl(entry);
        }
      }
      rows.set(origin, row);
    }
    return [...rows.values()].sort((a, b) => b.saved - a.saved);
  }, [savedTickets, performanceRowsById]);

  if (savedTickets.length === 0) {
    return (
      <EmptyState
        title="No activity to show yet"
        description="Save a ticket on today’s fixture board and your settlement record, ROI and recent activity will appear here."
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
    );
  }

  return (
    <div className="space-y-6">
      <SlipPerformancePanel
        analytics={analytics}
        daily={daily}
        oddsBands={oddsBands}
        marketTypes={marketTypes}
        todayDate={todayDate}
        selectedDate={selectedDate}
        stakeInput={stakeInput}
        effectiveStake={effectiveStake}
        onStakeInputChange={handleStakeInputChange}
        onStakeInputBlur={handleStakeInputBlur}
      />

      <DataCard
        title="Your ticket record by source"
        subtitle="Per-user feedback loop: how tickets from each source settled (your saved slips only)"
      >
        {byOrigin.length === 0 ? (
          <p className="text-sm text-slate-500">No saved tickets yet.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[520px] text-left text-sm">
              <caption className="sr-only">Saved ticket performance by source</caption>
              <thead>
                <tr className="border-b border-slate-200 text-xs uppercase tracking-wide text-slate-500">
                  <th className="py-2 pr-3 font-semibold">Source</th>
                  <th className="py-2 pr-3 text-right font-semibold">Saved</th>
                  <th className="py-2 pr-3 text-right font-semibold">Settled</th>
                  <th className="py-2 pr-3 text-right font-semibold">Wins</th>
                  <th className="py-2 pr-3 text-right font-semibold">Profit</th>
                  <th className="py-2 text-right font-semibold">ROI</th>
                </tr>
              </thead>
              <tbody>
                {byOrigin.map((row) => {
                  const roi = row.staked > 0 ? (row.profitUnits / row.staked) * 100 : null;
                  return (
                    <tr key={row.origin} className="border-b border-slate-100 last:border-0">
                      <td className="py-2 pr-3 font-medium text-slate-800">{SLIP_ORIGIN_LABELS[row.origin] ?? row.origin}</td>
                      <td className="py-2 pr-3 text-right font-mono text-slate-700">{row.saved}</td>
                      <td className="py-2 pr-3 text-right font-mono text-slate-700">{row.settled}</td>
                      <td className="py-2 pr-3 text-right font-mono text-slate-700">{row.wins}</td>
                      <td className={`py-2 pr-3 text-right font-mono ${pnlTone(row.profitUnits)}`}>{fmtUnits(row.profitUnits)}</td>
                      <td className={`py-2 text-right font-mono ${pnlTone(roi ?? 0)}`}>{fmtSignedPercent(roi)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            <p className="mt-2 text-xs text-slate-500">Based on your saved tickets only. This is personal record-keeping, not a global model claim.</p>
          </div>
        )}
      </DataCard>

      <RecentActivityList
        rows={recent}
        total={savedTickets.length}
        todayDate={todayDate}
        selectedDate={selectedDate}
      />
    </div>
  );
}
