import { useState } from "react";
import { ChevronDown, ChevronUp } from "lucide-react";
import { formatKickoff, type SelectionSummary } from "../../lib/api";
import { matchStatusText, matchDisplayState, selectionStatusLabel } from "../../pages/dailyTickets/helpers";
import { DecisionPanel } from "./DecisionPanel";
import { MarketTileGrid } from "./MarketTileGrid";

/**
 * One match card in accatik's layout: a context row, the teams and score,
 * a single decision surface, an expandable brief with the full market ladder,
 * and the market tile grid — instead of a row per market.
 */
export default function MatchCard({
  selections,
  onSelect,
  onOpenMatch,
  onOpenDetails,
  compact = false,
}: {
  selections: SelectionSummary[]
  onSelect: (row: SelectionSummary) => void
  onOpenMatch?: (matchId: number, predictionId?: number) => void
  /** Opens the match details dialog for this fixture. */
  onOpenDetails: () => void
  compact?: boolean
}) {
  const [briefOpen, setBriefOpen] = useState(false);
  const first = selections[0];
  const displayState = matchDisplayState(first);
  const best = selections.reduce((a, b) => (a.q_score > b.q_score ? a : b));
  const pickOutcomes = selections.reduce<Record<"won" | "lost" | "void" | "pending", number>>(
    (counts, row) => {
      const outcome = row.result === "won" || row.result === "lost" || row.result === "void" ? row.result : "pending";
      counts[outcome] += 1;
      return counts;
    },
    { won: 0, lost: 0, void: 0, pending: 0 },
  );
  const outcomeClass = (outcome: "won" | "lost" | "void" | "pending") =>
    outcome === "won" ? "bg-emerald-50 text-emerald-700 border-emerald-200"
    : outcome === "lost" ? "bg-red-50 text-red-700 border-red-200"
    : outcome === "void" ? "bg-amber-50 text-amber-700 border-amber-200"
    : "bg-slate-100 text-slate-600 border-slate-200";
  const score = first.home_goals != null && first.away_goals != null
    ? `${first.home_goals}–${first.away_goals}`
    : null;
  const statusTone = displayState === "live" ? "text-emerald-700"
    : displayState === "finished" ? "text-slate-700"
    : displayState === "scheduled" ? "text-sky-700"
    : "text-amber-800";
  const showSecondary = !compact || briefOpen;

  return (
    <article
      aria-label={`${first.home_team} vs ${first.away_team}`}
      className="match-card overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm transition-colors"
    >
      <div className={`${compact ? "space-y-2 p-3" : "space-y-3.5 p-4 sm:p-5"}`}>
        {/* Context row: competition · kickoff · status, like accatik's meta row. */}
        <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-slate-500">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span className="font-medium text-slate-700">{first.competition}</span>
            <span aria-hidden="true">·</span>
            <span className="font-mono font-semibold tabular-nums text-slate-700">{formatKickoff(first.kickoff_at)}</span>
            <span aria-hidden="true">·</span>
            <span className={`font-mono font-semibold tabular-nums ${statusTone}`}>{matchStatusText(first)}</span>
          </div>
          <div className="match-row-picks-badges flex flex-wrap items-center justify-end gap-1">
            {(["won", "lost", "void", "pending"] as const)
              .filter((outcome) => pickOutcomes[outcome] > 0)
              .map((outcome) => (
                <b key={outcome} className={`market-result inline-flex items-center rounded-full border px-2 py-0.5 text-xs font-semibold ${outcomeClass(outcome)} ${outcome}`}>
                  {selectionStatusLabel(outcome)}
                  {pickOutcomes[outcome] > 1 ? ` ×${pickOutcomes[outcome]}` : ""}
                </b>
              ))}
          </div>
        </div>

        {/* Teams and score, on one line; the match name opens the details dialog. */}
        <button
          type="button"
          className="match-row-teams block max-w-full text-left cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-700"
          title={`Open details for ${first.home_team} vs ${first.away_team}`}
          aria-haspopup="dialog"
          onClick={onOpenDetails}
        >
          <span className="flex flex-wrap items-baseline gap-x-2.5 gap-y-1">
            <span className="text-lg font-semibold tracking-tight text-slate-900 underline decoration-transparent underline-offset-2 transition-colors hover:text-emerald-800 hover:decoration-emerald-700">{first.home_team}</span>
            {score ? (
              <span className="font-mono text-base font-bold tabular-nums text-slate-900">{score}</span>
            ) : (
              <span className="text-sm font-medium text-slate-600">vs</span>
            )}
            <span className="text-lg font-semibold tracking-tight text-slate-900 underline decoration-transparent underline-offset-2 transition-colors hover:text-emerald-800 hover:decoration-emerald-700">{first.away_team}</span>
            <span aria-hidden="true" className="shrink-0 text-xs font-semibold text-emerald-800">Details ↗</span>
            <span className="sr-only">Open match details</span>
          </span>
        </button>

        {/* The one decision surface for this match. */}
        <DecisionPanel best={best} selections={selections} />

        {/* Brief toggle: the full ladder and pick detail live behind it. */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => setBriefOpen((value) => !value)}
            aria-expanded={briefOpen}
            aria-controls={`brief-${first.match_id}`}
            className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg border border-slate-200 px-3 py-1.5 text-sm font-medium text-slate-600 transition-colors hover:border-slate-300 hover:bg-slate-50 hover:text-slate-900 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-700"
          >
            {briefOpen ? "Hide brief" : "Match brief"}
            {briefOpen ? <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" /> : <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />}
          </button>
        </div>

        {briefOpen && (
          <MatchBrief selections={selections} onSelect={onSelect} onOpenMatch={onOpenMatch} showSecondary={showSecondary} />
        )}

        <MarketTileGrid selections={selections} />
      </div>
    </article>
  );
}

/** The expandable brief: full market ladder, decision reasons and settlement. */
function MatchBrief({
  selections,
  onSelect,
  onOpenMatch,
  showSecondary,
}: {
  selections: SelectionSummary[]
  onSelect: (row: SelectionSummary) => void
  onOpenMatch?: (matchId: number, predictionId?: number) => void
  showSecondary: boolean
}) {
  const first = selections[0];
  const ladder = [...selections].sort((a, b) => b.q_score - a.q_score);
  return (
    <div id={`brief-${first.match_id}`} className="space-y-3 rounded-lg border border-slate-200 bg-slate-50/60 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-sm font-semibold text-slate-700">Market ladder</span>
        {onOpenMatch && (
          <button
            type="button"
            className="inline-flex items-center rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-sm font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-700"
            onClick={() => onOpenMatch(first.match_id, ladder[0]?.prediction_id)}
          >
            Full match analysis
          </button>
        )}
      </div>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[560px] text-left text-sm">
          <thead>
            <tr className="border-b border-slate-200 text-xs uppercase tracking-wide text-slate-500">
              <th className="py-1.5 pr-2 font-semibold">Market</th>
              <th className="py-1.5 pr-2 font-semibold">Odds</th>
              <th className="py-1.5 pr-2 font-semibold">Model</th>
              <th className="py-1.5 pr-2 font-semibold">Q</th>
              <th className="py-1.5 pr-2 font-semibold">Edge</th>
              <th className="py-1.5 pr-2 font-semibold">Result</th>
              <th className="py-1.5 font-semibold"><span className="sr-only">Actions</span></th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {ladder.map((row) => (
              <tr key={row.prediction_id} className="text-slate-700">
                <td className="py-1.5 pr-2">
                  <span className="block text-xs text-slate-500">{row.market === row.selection ? "" : row.market.replace(/_/g, " ")}</span>
                  <b className="font-semibold text-slate-900">{row.selection.replace(/_/g, " ")}</b>
                </td>
                <td className="py-1.5 pr-2 font-mono tabular-nums">{row.best_odds != null ? `${row.best_odds.toFixed(2)}×` : "—"}</td>
                <td className="py-1.5 pr-2 font-mono tabular-nums">{row.model_probability != null ? `${(row.model_probability * 100).toFixed(1)}%` : "—"}</td>
                <td className="py-1.5 pr-2 font-mono tabular-nums">Q {row.q_score.toFixed(1)}{row.q_grade ? ` · ${row.q_grade}` : ""}</td>
                <td className="py-1.5 pr-2 font-mono tabular-nums">{row.edge != null ? `${(row.edge * 100).toFixed(1)}%` : "—"}</td>
                <td className="py-1.5 pr-2 text-xs">{selectionStatusLabel((row.result ?? (row.match_status === "live" ? "inplay" : "pending")) as "won" | "lost" | "void" | "inplay" | "pending")}</td>
                <td className="py-1.5 text-right">
                  <button
                    type="button"
                    className="btn-ghost btn-sm inline-flex items-center rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-700"
                    onClick={() => onSelect(row)}
                  >
                    Details
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {showSecondary && ladder[0]?.active_models?.length ? (
        <p className="text-xs text-slate-500">Active models: {ladder[0].active_models.join(", ")}</p>
      ) : null}
    </div>
  );
}
