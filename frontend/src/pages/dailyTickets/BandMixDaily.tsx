import { useEffect, useMemo, useState } from "react";
import type {
  BandMixCell,
  BandMixDailyData,
  BandMixLifecycleData,
  BandMixPick,
  SelectionSummary,
} from "../../lib/api";
import {
  fetchBandMixDaily,
  fetchBandMixLifecycle,
  formatKickoff,
  formatMarket,
  formatSelection,
} from "../../lib/api";
import { bandSortValue, useSortableRows } from "../../components/SortableTable";

const pct = (value: number | null | undefined) => value == null ? "—" : `${(value * 100).toFixed(2)}%`;
const signedPct = (value: number | null | undefined) => value == null ? "—" : `${value >= 0 ? "+" : ""}${(value * 100).toFixed(2)}%`;
const pairLabel = (row: { qwantej_band: string; market_band: string }) => `${row.qwantej_band} × ${row.market_band}`;

function captureLabel(value: string | null | undefined): string {
  if (!value) return "capture time unavailable";
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime())
    ? "capture time unavailable"
    : parsed.toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' });
}

const REASON_LABELS: Record<string, string> = {
  INSUFFICIENT_SAMPLE: "Too few settled picks",
  HIT_RATE_BELOW_THRESHOLD: "Hit rate below 90%",
  ROI_BELOW_THRESHOLD: "ROI below 3.5%",
  REVIEW_REQUIRED: "Held for model/market review",
  NO_HISTORY: "No settled history",
};

function statusClass(status: string): string {
  if (status === "active") return "border-emerald-200 bg-emerald-50 text-emerald-700";
  if (status === "review") return "border-amber-200 bg-amber-50 text-amber-700";
  return "border-slate-200 bg-slate-50 text-slate-600";
}

function transitionClass(transition: string): string {
  if (transition === "promoted") return "border-emerald-200 bg-emerald-50 text-emerald-700";
  if (transition === "demoted") return "border-red-200 bg-red-50 text-red-700";
  if (transition === "flagged_review") return "border-amber-200 bg-amber-50 text-amber-700";
  return "border-slate-200 bg-white text-slate-600";
}

function toSelection(row: BandMixPick): SelectionSummary {
  return {
    prediction_id: row.prediction_id,
    match_id: row.match_id,
    home_team: row.home_team ?? "Unknown",
    away_team: row.away_team ?? "Unknown",
    competition: row.competition ?? "Unknown",
    kickoff_at: row.kickoff_at,
    market: row.market,
    selection: row.selection,
    model_probability: row.model_probability,
    q_score: row.q_score,
    q_grade: row.q_grade ?? undefined,
    edge: row.edge,
    best_odds: row.odds,
    result: row.result,
  };
}

export function BandMixDaily({
  date,
  onSelect,
}: {
  date: string;
  onSelect?: (row: SelectionSummary) => void;
}) {
  const [data, setData] = useState<BandMixDailyData | null>(null);
  const [lifecycle, setLifecycle] = useState<BandMixLifecycleData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<"all" | "active" | "review">("all");

  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    const load = async () => {
      try {
        const [value, history] = await Promise.all([
          fetchBandMixDaily(date, controller.signal),
          fetchBandMixLifecycle(controller.signal),
        ]);
        if (!active) return;
        setData(value);
        setLifecycle(history);
        setError(null);
      } catch (cause) {
        if (active && !controller.signal.aborted) {
          setError(cause instanceof Error ? cause.message : "Unable to load the band table");
        }
      } finally {
        if (active) setLoading(false);
      }
    };
    void load();
    const timer = window.setInterval(() => void load(), 60_000);
    return () => { active = false; controller.abort(); window.clearInterval(timer); };
  }, [date]);

  const cells = useMemo(() => {
    const rows = data?.table ?? [];
    if (filter === "active") return rows.filter(row => row.status === "active");
    if (filter === "review") return rows.filter(row => row.status === "review");
    return rows;
  }, [data, filter]);

  const table = useSortableRows(cells, {
    q: (row: BandMixCell) => bandSortValue(row.qwantej_band),
    m: (row: BandMixCell) => bandSortValue(row.market_band),
    status: (row: BandMixCell) => row.status,
    n: (row: BandMixCell) => row.sample_size,
    hit: (row: BandMixCell) => row.hit_rate,
    roi: (row: BandMixCell) => row.roi,
    recentN: (row: BandMixCell) => row.recent_sample_size,
    recentRoi: (row: BandMixCell) => row.recent_roi,
    reason: (row: BandMixCell) => row.reason,
  }, { key: "n", direction: "desc" });

  const picks = useSortableRows(data?.rows ?? [], {
    kickoff: (row: BandMixPick) => row.kickoff_at,
    fixture: (row: BandMixPick) => row.home_team ?? "",
    band: (row: BandMixPick) => bandSortValue(row.qwantej_band),
    selection: (row: BandMixPick) => `${formatMarket(row.market)} ${formatSelection(row.selection)}`,
    odds: (row: BandMixPick) => row.odds,
    roi: (row: BandMixPick) => row.mix_roi,
    result: (row: BandMixPick) => row.result,
  }, { key: "kickoff", direction: "asc" });

  const scan = data?.scan ?? null;
  const summary = data?.summary ?? null;
  const transitions = (lifecycle?.events ?? []).filter(event => event.transition !== "unchanged").slice(0, 12);
  const transitionsTable = useSortableRows(transitions, {
    date: (event) => event.target_date,
    band: (event) => pairLabel(event),
    transition: (event) => event.transition,
    n: (event) => event.sample_size,
    roi: (event) => event.roi,
    reason: (event) => event.reason,
  }, { key: "date", direction: "desc" });

  return (
    <div className="space-y-4">
      <section className="rounded-xl border border-slate-200 bg-white overflow-hidden">
        <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-200 px-4 py-4">
          <div className="min-w-0 space-y-1">
            <h2 className="text-lg font-bold text-slate-900">Band qualification · model record</h2>
            <p className="text-base leading-relaxed text-slate-600">
              QwantEj band × market band, recalculated daily from settled evidence before the target day.
              Active cells feed an outcome-blind picks ledger; nothing here publishes a ticket.
            </p>
          </div>
          <div className="space-y-1 text-sm text-slate-600 sm:text-right">
            <span className="block"><b className="font-mono tabular-nums text-slate-900">{data?.active_cells.length ?? 0}</b> active · <b className="font-mono tabular-nums text-slate-900">{data?.review_cells.length ?? 0}</b> in review · <b className="font-mono tabular-nums text-slate-900">{scan?.all_cells ?? 0}</b> observed</span>
            <span className="block">Target {date} · evidence through {scan?.evidence_through ?? "—"}</span>
            <span className="block">Policy {scan?.policy_version ?? "—"} · {scan?.capture_source ?? "—"}</span>
          </div>
        </div>

        <div className="px-4 py-4 space-y-4">
          {error && (
            <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800" role="alert">
              {error} Showing the last loaded table.
            </div>
          )}
          {loading && !data && <p className="text-base text-slate-600" role="status">Loading the band table…</p>}
          {scan?.reconstructed && (
            <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900" role="status">
              Historical view: this scan was reconstructed after the fact and did not freeze picks on the day.
            </p>
          )}
          {scan?.provisional && (
            <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900" role="status">
              Future date: the evidence window is still open, so this scan is provisional and unsaved.
            </p>
          )}

          {data && (
            <>
              <div className="flex flex-wrap items-center gap-2">
                {(["all", "active", "review"] as const).map(option => (
                  <button
                    key={option}
                    type="button"
                    onClick={() => setFilter(option)}
                    className={`min-h-11 rounded-lg border px-3 py-2 text-sm font-semibold transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-700 ${filter === option ? "border-emerald-700 bg-emerald-700 text-white" : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50"}`}
                    aria-pressed={filter === option}
                  >
                    {option === "all" ? "All cells" : option === "active" ? "Promoted" : "In review"}
                  </button>
                ))}
                <span className="ml-auto text-sm text-slate-500">
                  Gate: hit ≥ {pct(scan?.rules.min_hit_rate)} · ROI ≥ {pct(scan?.rules.min_roi)} · N ≥ {scan?.rules.min_sample}
                </span>
              </div>

              {cells.length === 0 && (
                <p className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-4 text-center text-base text-slate-600">
                  No band cells match this filter.
                </p>
              )}
              {cells.length > 0 && (
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[900px] border-collapse text-sm">
                    <thead>
                      <tr className="border-b border-slate-200">
                        {table.header("q", "QwantEj band")}
                        {table.header("m", "Market band")}
                        {table.header("status", "Status")}
                        {table.header("n", "N")}
                        {table.header("hit", "Hit rate")}
                        {table.header("roi", "ROI")}
                        {table.header("recentN", "60d N")}
                        {table.header("recentRoi", "60d ROI")}
                        {table.header("reason", "Reason")}
                      </tr>
                    </thead>
                    <tbody>
                      {table.sorted.map(row => (
                        <tr key={pairLabel(row)} className="border-b border-slate-100 last:border-0">
                          <td className="px-2 py-2 font-mono tabular-nums text-slate-800">{row.qwantej_band}</td>
                          <td className="px-2 py-2 font-mono tabular-nums text-slate-800">{row.market_band}</td>
                          <td className="px-2 py-2">
                            <span className={`inline-flex rounded-full border px-2 py-0.5 text-xs font-semibold ${statusClass(row.status)}`}>{row.status}</span>
                          </td>
                          <td className="px-2 py-2 text-right font-mono tabular-nums text-slate-800">{row.sample_size}</td>
                          <td className="px-2 py-2 text-right font-mono tabular-nums text-slate-800">{pct(row.hit_rate)}</td>
                          <td className={`px-2 py-2 text-right font-mono tabular-nums ${row.roi != null && row.roi >= 0 ? "text-emerald-700" : "text-red-700"}`}>{signedPct(row.roi)}</td>
                          <td className="px-2 py-2 text-right font-mono tabular-nums text-slate-600">{row.recent_sample_size || "—"}</td>
                          <td className="px-2 py-2 text-right font-mono tabular-nums text-slate-600">{signedPct(row.recent_roi)}</td>
                          <td className="px-2 py-2 text-slate-600">{row.reason ? REASON_LABELS[row.reason] ?? row.reason : "—"}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </>
          )}
        </div>
      </section>

      <section className="rounded-xl border border-slate-200 bg-white overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-4 py-4">
          <div>
            <h2 className="text-lg font-bold text-slate-900">Picks for target {data?.target_date ?? date}</h2>
            <p className="text-sm text-slate-600">One selection per fixture, from promoted cells only, frozen before kickoff.</p>
            <p className="text-xs text-slate-500">Scan frozen {captureLabel(scan?.captured_at)}{scan?.capture_source ? ` · ${scan.capture_source}` : ""}</p>
          </div>
          {summary && (
            <span className="text-sm text-slate-600">
              <b className="font-mono tabular-nums text-slate-900">{summary.picks}</b> picks · {summary.settled} settled · {summary.wins}W / {summary.losses}L · ROI {signedPct(summary.roi)}
            </span>
          )}
        </div>
        <div className="px-4 py-4">
          {data && picks.sorted.length === 0 && (
            <p className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-4 text-center text-base text-slate-600">
              No promoted cell matched a pre-kickoff prediction for this target date. An empty day is valid evidence.
            </p>
          )}
          {data && picks.sorted.length > 0 && (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[900px] border-collapse text-sm">
                <thead>
                  <tr className="border-b border-slate-200">
                    {picks.header("kickoff", "Kickoff")}
                    {picks.header("fixture", "Fixture")}
                    {picks.header("band", "Band mix")}
                    {picks.header("selection", "Selection")}
                    {picks.header("odds", "Odds", "num-col")}
                    {picks.header("roi", "Cell ROI", "num-col")}
                    {picks.header("result", "Result")}
                  </tr>
                </thead>
                <tbody>
                  {picks.sorted.map(row => (
                    <tr
                      key={row.prediction_id}
                      className={`border-b border-slate-100 last:border-0 ${onSelect ? "cursor-pointer hover:bg-slate-50" : ""}`}
                      onClick={() => onSelect?.(toSelection(row))}
                    >
                      <td className="px-2 py-2 whitespace-nowrap text-slate-600">{formatKickoff(row.kickoff_at)}</td>
                      <td className="px-2 py-2 text-slate-800">{row.home_team} v {row.away_team}</td>
                      <td className="px-2 py-2 font-mono tabular-nums text-slate-700">{pairLabel(row)}</td>
                      <td className="px-2 py-2 text-slate-700">{formatMarket(row.market)} · {formatSelection(row.selection)}</td>
                      <td className="px-2 py-2 text-right font-mono tabular-nums text-slate-800">{row.odds?.toFixed(2)}</td>
                      <td className="px-2 py-2 text-right font-mono tabular-nums text-emerald-700">{signedPct(row.mix_roi)}</td>
                      <td className="px-2 py-2 text-slate-700">{row.result ?? "pending"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </section>

      {transitions.length > 0 && (
        <section className="rounded-xl border border-slate-200 bg-white overflow-hidden">
          <div className="border-b border-slate-200 px-4 py-4">
            <h2 className="text-lg font-bold text-slate-900">Recent promotions &amp; demotions</h2>
            <p className="text-sm text-slate-600">Append-only daily lifecycle evidence. Unchanged days are hidden.</p>
          </div>
          <div className="px-4 py-4 overflow-x-auto">
            <table className="w-full min-w-[700px] border-collapse text-sm">
              <thead>
                <tr className="border-b border-slate-200">
                  {transitionsTable.header("date", "Date")}
                  {transitionsTable.header("band", "Band mix")}
                  {transitionsTable.header("transition", "Transition")}
                  {transitionsTable.header("n", "N")}
                  {transitionsTable.header("roi", "ROI")}
                  {transitionsTable.header("reason", "Reason")}
                </tr>
              </thead>
              <tbody>
                {transitionsTable.sorted.map((event, index) => (
                  <tr key={`${event.target_date}-${event.qwantej_band}-${event.market_band}-${index}`} className="border-b border-slate-100 last:border-0">
                    <td className="px-2 py-2 font-mono tabular-nums text-slate-600">{event.target_date}</td>
                    <td className="px-2 py-2 font-mono tabular-nums text-slate-800">{pairLabel(event)}</td>
                    <td className="px-2 py-2"><span className={`inline-flex rounded-full border px-2 py-0.5 text-xs font-semibold ${transitionClass(event.transition)}`}>{event.transition}</span></td>
                    <td className="px-2 py-2 font-mono tabular-nums text-slate-800">{event.sample_size}</td>
                    <td className="px-2 py-2 font-mono tabular-nums text-slate-800">{signedPct(event.roi)}</td>
                    <td className="px-2 py-2 text-slate-600">{event.reason ? REASON_LABELS[event.reason] ?? event.reason : "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  );
}

export default BandMixDaily;
