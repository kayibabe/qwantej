import { Check } from "lucide-react";
import {
  formatMarket,
  formatSelection,
  type SelectionSummary,
} from "../../lib/api";
import { gradeTone } from "../../pages/dailyTickets/helpers";
import { useAccaSlip } from "./AccaSlipContext";

export function matchKickoffPassed(row: SelectionSummary) {
  const kickoff = Date.parse(row.kickoff_at);
  return Number.isFinite(kickoff) && kickoff <= Date.now();
}

function outcomeTone(result: SelectionSummary["result"]) {
  return result === "won"
    ? "border-emerald-200 bg-emerald-50/70 text-slate-900"
    : result === "lost"
    ? "border-red-200/80 bg-red-50/45 text-slate-900"
    : result === "void"
    ? "border-amber-200 bg-amber-50/60 text-slate-900"
    : "border-slate-200 bg-slate-50 text-slate-900 hover:border-slate-300 hover:bg-white";
}

/**
 * Probability-ordered market tiles for one match, in accatik's style: each tile
 * is a bet that can be dropped straight into the accumulator slip, and settled
 * markets keep their result colour after the whistle.
 */
export function MarketTileGrid({ selections }: { selections: SelectionSummary[] }) {
  const { isInSlip, legForMatch, toggleLeg } = useAccaSlip();

  if (selections.length === 0) {
    return (
      <p className="pt-1 text-sm text-slate-600">
        No qualified markets are available for this match.
      </p>
    );
  }

  return (
    <div className="space-y-2 pt-1">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <p className="text-sm font-semibold text-slate-700">Qualified markets</p>
        <p className="text-sm text-slate-600">Sorted by highest Q-score · tap a market to add it to the ACCA slip</p>
      </div>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">
        {selections.map((row) => {
          const selected = isInSlip(row.prediction_id);
          const matchLeg = legForMatch(row.match_id);
          const kickoffPassed = matchKickoffPassed(row);
          const noPrice = row.best_odds == null || !Number.isFinite(row.best_odds);
          const disabled = kickoffPassed || noPrice;
          const grade = gradeTone(row.q_grade);
          return (
            <button
              key={row.prediction_id}
              type="button"
              onClick={disabled ? undefined : () => toggleLeg(row)}
              disabled={disabled}
              aria-pressed={selected}
              title={[
                kickoffPassed
                  ? "Kickoff has passed — this price is no longer available for a new slip leg."
                  : noPrice
                  ? "No captured bookmaker price for this market."
                  : `Model chance ${((row.model_probability ?? 0) * 100).toFixed(1)}% · Q ${row.q_score.toFixed(1)}${row.q_grade ? ` (${row.q_grade})` : ""}`,
                row.source_bookmaker,
                row.reason_codes?.length ? row.reason_codes.join(" · ") : null,
              ]
                .filter(Boolean)
                .join(" — ")}
              className={`group flex min-h-[64px] flex-col justify-between rounded-lg border p-2.5 text-left transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-emerald-700 disabled:cursor-not-allowed disabled:opacity-80 ${
                selected
                  ? "border-emerald-700 bg-emerald-700 text-white"
                  : outcomeTone(row.result ?? null)
              }`}
            >
              <div className="flex w-full items-center justify-between gap-1">
                <span className={`min-w-0 truncate text-xs font-medium ${selected ? "text-emerald-100" : "text-slate-600"}`}>
                  {formatMarket(row.market)}
                </span>
                {selected && <Check className="h-3.5 w-3.5 shrink-0 text-emerald-100" aria-label="In ACCA slip" />}
              </div>
              <span className={`block min-w-0 truncate text-sm font-semibold ${selected ? "text-white" : "text-slate-900"}`}>
                {formatSelection(row.selection)}
              </span>
              <div className="flex w-full items-center justify-between gap-1">
                <span className={`font-mono text-xs tabular-nums ${selected ? "text-emerald-100" : "text-slate-600"}`}>
                  {row.best_odds != null ? `${row.best_odds.toFixed(2)}×` : "—"}
                </span>
                <span className={`flex items-center gap-1 font-mono text-xs tabular-nums ${selected ? "text-emerald-100" : "text-slate-600"}`}>
                  {row.q_grade ? (
                    <b className={`rounded border px-1 ${selected ? "border-emerald-300/60" : grade === "a" ? "border-emerald-200 text-emerald-700" : grade === "b" ? "border-amber-200 text-amber-700" : "border-slate-200 text-slate-700"}`}>
                      {row.q_grade}
                    </b>
                  ) : null}
                  {row.model_probability != null ? `${(row.model_probability * 100).toFixed(0)}%` : "—"}
                </span>
              </div>
              {matchLeg && matchLeg.prediction_id !== row.prediction_id && !disabled ? (
                <span className="text-[11px] font-medium text-amber-700">Swaps the leg on this match</span>
              ) : null}
            </button>
          );
        })}
      </div>
    </div>
  );
}
