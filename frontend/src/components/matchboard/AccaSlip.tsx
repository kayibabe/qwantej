import { useState } from "react";
import { ChevronDown, ChevronUp, Trash2, X } from "lucide-react";
import { formatMarket, formatSelection, formatKickoff } from "../../lib/api";
import { slipSummary, useAccaSlip, MAX_SLIP_LEGS } from "./AccaSlipContext";

const RESULT_TONE: Record<string, string> = {
  won: "bg-emerald-50 text-emerald-700 border-emerald-200",
  lost: "bg-red-50 text-red-700 border-red-200",
  void: "bg-amber-50 text-amber-700 border-amber-200",
  pending: "bg-slate-100 text-slate-600 border-slate-200",
};

function pct(value: number | null) {
  if (value == null) return "—";
  return `${value >= 0 ? "+" : ""}${(value * 100).toFixed(1)}%`;
}

/**
 * The accumulator slip, in accatik's style: a collapsible panel listing the
 * selected legs with combined odds, combined model probability and the
 * independent-leg EV estimate. State persists in this browser.
 */
export default function AccaSlip() {
  const { legs, removeLeg, clear } = useAccaSlip();
  const [open, setOpen] = useState(legs.length > 0);
  const [stake, setStake] = useState("1");
  const [copied, setCopied] = useState(false);
  const summary = slipSummary(legs);
  const stakeValue = Number(stake);
  const validStake = Number.isFinite(stakeValue) && stakeValue > 0;
  const potentialReturn = validStake && summary.combinedOdds != null ? stakeValue * summary.combinedOdds : null;

  const copySlip = async () => {
    const text = legs
      .map((leg) => `${leg.home_team} v ${leg.away_team} — ${formatSelection(leg.selection)} @ ${leg.best_odds?.toFixed(2) ?? "—"}`)
      .join("\n");
    const header = `ACCA slip · ${legs.length} legs · combined odds ${summary.combinedOdds?.toFixed(2) ?? "—"}×`;
    try {
      await navigator.clipboard.writeText(`${header}\n${text}`);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      /* clipboard unavailable */
    }
  };

  if (legs.length === 0) return null;

  return (
    <aside
      className="acca-slip fixed bottom-3 right-3 z-50 w-[calc(100vw-1.5rem)] max-w-sm overflow-hidden rounded-xl border border-slate-300 bg-white shadow-2xl sm:bottom-5 sm:right-5"
      aria-label="ACCA slip"
    >
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        className="flex w-full items-center justify-between gap-2 border-b border-slate-200 bg-emerald-700 px-3 py-2.5 text-left text-white cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-700"
      >
        <span className="min-w-0">
          <b className="block text-sm font-bold">ACCA slip · {legs.length}/{MAX_SLIP_LEGS} legs</b>
          <span className="block font-mono text-xs tabular-nums text-emerald-100">
            {summary.combinedOdds != null ? `${summary.combinedOdds.toFixed(2)}× combined` : "Missing prices"}
            {summary.expectedValue != null ? ` · EV ${pct(summary.expectedValue * 100)}` : ""}
          </span>
        </span>
        {open ? <ChevronDown className="h-4 w-4 shrink-0" aria-hidden="true" /> : <ChevronUp className="h-4 w-4 shrink-0" aria-hidden="true" />}
      </button>
      {open && (
        <div className="max-h-[50vh] overflow-y-auto">
          <ul className="divide-y divide-slate-100">
            {legs.map((leg) => (
              <li key={leg.prediction_id} className="flex items-start justify-between gap-2 px-3 py-2">
                <div className="min-w-0">
                  <span className="block truncate text-xs text-slate-500">
                    {leg.home_team} v {leg.away_team} · {formatKickoff(leg.kickoff_at)}
                  </span>
                  <b className="block truncate text-sm font-semibold text-slate-900">{formatSelection(leg.selection)}</b>
                  <span className="flex flex-wrap items-center gap-1.5 text-xs text-slate-600">
                    <span>{formatMarket(leg.market)}</span>
                    <span className="font-mono tabular-nums">@ {leg.best_odds != null ? `${leg.best_odds.toFixed(2)}×` : "—"}</span>
                    {leg.model_probability != null && <span className="font-mono tabular-nums">{(leg.model_probability * 100).toFixed(0)}%</span>}
                    {leg.result && (
                      <b className={`inline-flex items-center rounded-full border px-1.5 text-xs font-semibold ${RESULT_TONE[leg.result] ?? RESULT_TONE.pending}`}>
                        {leg.result === "won" ? "Won" : leg.result === "lost" ? "Lost" : "Void"}
                      </b>
                    )}
                  </span>
                </div>
                <button
                  type="button"
                  className="mt-0.5 inline-flex min-h-9 min-w-9 shrink-0 items-center justify-center rounded-md text-slate-500 hover:bg-red-50 hover:text-red-600 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-700"
                  aria-label={`Remove ${formatSelection(leg.selection)} from the slip`}
                  onClick={() => removeLeg(leg.prediction_id)}
                >
                  <X className="h-4 w-4" aria-hidden="true" />
                </button>
              </li>
            ))}
          </ul>
          <div className="space-y-2 border-t border-slate-200 bg-slate-50/70 px-3 py-3 text-sm">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-xs tabular-nums text-slate-700">
              <span>Combined model chance {summary.combinedProbability != null ? `${(summary.combinedProbability * 100).toFixed(1)}%` : "—"}</span>
              <span>·</span>
              <span>Combined EV {summary.expectedValue != null ? pct(summary.expectedValue * 100) : "—"}</span>
              {summary.ticketResult && summary.ticketResult !== "pending" && (
                <b className={`inline-flex items-center rounded-full border px-1.5 text-xs font-semibold ${RESULT_TONE[summary.ticketResult] ?? RESULT_TONE.pending}`}>
                  Slip {summary.ticketResult === "won" ? "won" : summary.ticketResult === "lost" ? "lost" : "void"}
                </b>
              )}
            </div>
            <label className="flex items-center gap-2">
              <span className="shrink-0 text-sm font-semibold text-slate-600">Stake</span>
              <input
                type="number"
                min="0"
                step="0.1"
                value={stake}
                onChange={(event) => setStake(event.target.value)}
                className="h-9 w-20 rounded-lg border border-slate-200 bg-white px-2 text-sm tabular-nums text-slate-900 focus:border-emerald-700 focus:outline-none focus:ring-2 focus:ring-emerald-700"
                aria-label="Stake per slip"
              />
              <span className="text-sm text-slate-600">
                Return <b className="font-mono tabular-nums text-slate-900">{potentialReturn != null ? potentialReturn.toFixed(2) : "—"}</b>
              </span>
            </label>
            <p className="text-xs leading-relaxed text-slate-600">
              Independent-leg estimate; correlated legs overstate the combined EV. The slip is saved in this browser —
              settlement fills in when results load.
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={copySlip}
                className="inline-flex min-h-9 items-center rounded-lg bg-emerald-700 px-3 py-1.5 text-sm font-semibold text-white hover:bg-emerald-800 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-700"
              >
                {copied ? "Copied ✓" : "Copy slip"}
              </button>
              <button
                type="button"
                onClick={clear}
                className="inline-flex min-h-9 items-center gap-1 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-sm font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-700"
              >
                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" /> Clear
              </button>
            </div>
          </div>
        </div>
      )}
    </aside>
  );
}
