import { AlertTriangle, CheckCircle2, Clock3, MinusCircle, Watch } from "lucide-react";
import {
  formatMarket,
  formatSelection,
  type SelectionSummary,
} from "../../lib/api";
import { quoteFreshness } from "../../pages/dailyTickets/allMatchesShared";
import { slipSummary, useAccaSlip, type SlipLeg } from "./AccaSlipContext";
import { matchKickoffPassed } from "./MarketTileGrid";

const VERDICT: Record<"BET" | "WATCH" | "PASS", { badge: string; label: string; icon: typeof CheckCircle2; surface: string }> = {
  BET: {
    badge: "border-emerald-300 bg-emerald-100 text-emerald-900",
    label: "System bet",
    icon: CheckCircle2,
    surface: "border-emerald-200 border-l-emerald-500 bg-emerald-50/80",
  },
  WATCH: {
    badge: "border-amber-300 bg-amber-100 text-amber-900",
    label: "Watch",
    icon: Watch,
    surface: "border-amber-200 border-l-amber-500 bg-amber-50/60",
  },
  PASS: {
    badge: "border-slate-300 bg-slate-100 text-slate-800",
    label: "No bet",
    icon: MinusCircle,
    surface: "border-slate-200 border-l-slate-400 bg-slate-50",
  },
};

const SETTLED_SURFACE = "border-slate-200 border-l-slate-400 bg-slate-50";

function pct(value: number | null | undefined, signed = false) {
  if (value == null || !Number.isFinite(value)) return "—";
  return `${signed && value >= 0 ? "+" : ""}${(value * 100).toFixed(1)}%`;
}

function priceAgeLabel(iso: string | null | undefined) {
  if (!iso) return "Quote age unavailable";
  const captured = Date.parse(iso);
  if (!Number.isFinite(captured)) return "Quote age unavailable";
  const ageHours = Math.max(0, (Date.now() - captured) / 3_600_000);
  if (ageHours < 1) return `Priced ${Math.max(1, Math.round(ageHours * 60))}m ago`;
  if (ageHours < 24) return `Priced ${Math.round(ageHours)}h ago`;
  return `Priced ${Math.round(ageHours / 24)}d ago`;
}

const QUALITY_LABEL: Record<string, string> = {
  good: "Data quality good",
  review: "Data quality review",
  weak: "Data quality weak",
  unknown: "Data quality unknown",
};

const QUALITY_TONE: Record<string, string> = {
  good: "border-emerald-200 bg-emerald-50 text-emerald-700",
  review: "border-amber-200 bg-amber-50 text-amber-700",
  weak: "border-red-200 bg-red-50 text-red-700",
  unknown: "border-slate-200 bg-slate-50 text-slate-600",
};

const OUTCOME_TONE: Record<string, string> = {
  won: "border-emerald-200 bg-emerald-50 text-emerald-700",
  lost: "border-red-200 bg-red-50 text-red-700",
  void: "border-amber-200 bg-amber-50 text-amber-700",
  pending: "border-slate-200 bg-slate-100 text-slate-600",
};

/**
 * One decision surface per match card, following accatik's ValueDecision:
 * verdict, model-vs-book numbers, evidence chips and the ticket-impact line,
 * instead of repeating the fixture once per market.
 */
export function DecisionPanel({ best, selections }: { best: SelectionSummary; selections: SelectionSummary[] }) {
  const { legForMatch } = useAccaSlip();
  const leg = legForMatch(best.match_id);
  const isSettled = best.result === "won" || best.result === "lost" || best.result === "void";
  const verdictKey = (best.recommendation_status ?? "BET") as "BET" | "WATCH" | "PASS";
  const theme = isSettled
    ? { badge: "border-slate-300 bg-slate-100 text-slate-800", label: "Settled pick", icon: Clock3, surface: SETTLED_SURFACE }
    : VERDICT[verdictKey];
  const Icon = theme.icon;
  const freshness = quoteFreshness(best);
  const implied = best.source_fair_probability ?? best.source_implied_probability ?? best.avg_implied;
  const summary = slipSummary(leg ? [leg] : []);

  return (
    <section
      aria-label={`Decision for ${best.home_team} versus ${best.away_team}`}
      className={`rounded-lg border border-l-2 px-3 py-2.5 text-sm leading-snug ${theme.surface}`}
    >
      <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-2">
        <div className="min-w-0 space-y-1.5">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5">
            <span className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-xs font-bold uppercase leading-none tracking-wide ${theme.badge}`}>
              <Icon className="h-3 w-3" aria-hidden="true" />
              {theme.label}
            </span>
            {leg ? (
              <span className="inline-flex items-center gap-1 whitespace-nowrap rounded border border-emerald-300 bg-emerald-100 px-1.5 py-0.5 text-xs font-bold uppercase tracking-wide text-emerald-900">
                In slip @ {leg.best_odds != null ? `${leg.best_odds.toFixed(2)}×` : "—"}
              </span>
            ) : null}
            {best.result ? (
              <span className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-xs font-bold uppercase tracking-wide ${OUTCOME_TONE[best.result] ?? OUTCOME_TONE.pending}`}>
                Pick {best.result === "won" ? "won" : best.result === "lost" ? "lost" : "void"}
              </span>
            ) : null}
          </div>

          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-600">
            <span className="font-semibold text-slate-900">{formatSelection(best.selection)}</span>
            <span className="text-slate-400" aria-hidden="true">·</span>
            <span>{formatMarket(best.market)}</span>
            <span className="text-slate-400" aria-hidden="true">·</span>
            <span className="font-mono font-semibold tabular-nums text-slate-800">
              @ {best.best_odds != null ? `${best.best_odds.toFixed(2)}×` : "—"}
            </span>
          </div>

          {best.model_probability != null || implied != null ? (
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 font-mono text-xs tabular-nums text-slate-700">
              <span title="The QwantEj model's calibrated probability for this market.">
                <b className="font-semibold text-slate-900">{pct(best.model_probability)}</b> model
              </span>
              <span className="text-slate-300">vs</span>
              <span title="Bookmaker implied probability (fair/de-vigged when available).">
                <b className="font-semibold text-slate-900">{pct(implied)}</b> market
              </span>
              <span className="text-slate-300">·</span>
              <span title="Model chance minus market chance, in percentage points.">
                Edge {pct(best.edge, true).replace("%", " pp")}
              </span>
              <span className="text-slate-300">·</span>
              <span title="Expected value on one unit: model chance × captured odds − 1.">
                EV {pct(best.expected_value, true)}
              </span>
            </div>
          ) : (
            <p className="text-xs text-slate-600">
              The book price is shown for context; no model probability is attached to this selection.
            </p>
          )}

          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-600">
            <span className="rounded border border-slate-200 bg-white/80 px-1.5 py-0.5 font-semibold text-slate-700" title="Q-score grades the pick's supporting evidence.">
              Q {best.q_score.toFixed(1)}{best.q_grade ? ` · ${best.q_grade}` : ""}
            </span>
            {best.data_quality_status ? (
              <span className={`rounded border px-1.5 py-0.5 font-semibold ${QUALITY_TONE[best.data_quality_status] ?? QUALITY_TONE.unknown}`} title={`Data quality: ${best.data_quality_score != null ? `${Math.round(best.data_quality_score * 100)}%` : "score unavailable"}`}>
                {QUALITY_LABEL[best.data_quality_status] ?? QUALITY_LABEL.unknown}
              </span>
            ) : null}
            <span title={freshness.label}>{priceAgeLabel(best.source_odds_at)}</span>
            {best.bookmaker_count != null && (
              <span title="Number of bookmaker prices behind the captured best odds.">
                {best.bookmaker_count} book{best.bookmaker_count === 1 ? "" : "s"}
              </span>
            )}
            {best.clv_percentage != null && (
              <span
                className="rounded border border-slate-200 bg-white/80 px-1.5 py-0.5 font-semibold text-slate-700"
                title={`Captured ${best.best_odds?.toFixed(2) ?? "—"}× versus closing ${best.closing_decimal_odds?.toFixed(2) ?? "—"}×`}
              >
                CLV {pct(best.clv_percentage, true)}
              </span>
            )}
          </div>

          {leg && !isSettled && !matchKickoffPassed(best) ? (
            <TicketImpactLine leg={leg} summary={summary} />
          ) : null}

          {verdictKey === "WATCH" && best.recommendation_reasons?.length ? (
            <p className="text-xs text-amber-900" title={best.recommendation_risks?.join(" · ")}>
              <span className="font-semibold">Why watch:</span> {best.recommendation_reasons.slice(0, 2).join(" · ")}
            </p>
          ) : null}
          {verdictKey === "PASS" && best.recommendation_reasons?.length ? (
            <p className="text-xs text-slate-600">
              <span className="font-semibold">No bet:</span> {best.recommendation_reasons.slice(0, 2).join(" · ")}
            </p>
          ) : null}
          {verdictKey === "BET" && best.recommendation_risks?.length ? (
            <p className="text-xs text-slate-600" title="Risks the publication policy flagged for this pick.">
              <AlertTriangle className="mr-1 inline h-3 w-3 text-amber-600" aria-hidden="true" />
              {best.recommendation_risks.slice(0, 2).join(" · ")}
            </p>
          ) : null}
        </div>
        <span className="shrink-0 text-xs text-slate-500">
          {selections.length} qualified {selections.length === 1 ? "pick" : "picks"}
        </span>
      </div>
    </section>
  );
}

/** accatik's combined-EV line: what adding (or swapping) this leg does to the slip. */
function TicketImpactLine({ leg, summary }: { leg: SlipLeg; summary: ReturnType<typeof slipSummary> }) {
  const combinedEv = summary.expectedValue;
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 border-t border-slate-200/70 pt-1.5 text-xs text-slate-600">
      <span className="font-semibold text-slate-700">This slip</span>
      <span className="font-mono tabular-nums">1 leg</span>
      <span className="text-slate-300">·</span>
      <span className="font-mono tabular-nums">
        {formatSelection(leg.selection)} @ {leg.best_odds != null ? `${leg.best_odds.toFixed(2)}×` : "—"}
      </span>
      <span className="text-slate-300">·</span>
      <span className="font-mono tabular-nums">
        Combined odds {summary.combinedOdds != null ? `${summary.combinedOdds.toFixed(2)}×` : "needs a captured price"}
      </span>
      <span className="text-slate-300">·</span>
      <span className="font-mono tabular-nums">Combined EV {combinedEv != null ? pct(combinedEv, true) : "needs model numbers"}</span>
      <span className="rounded border border-amber-200 bg-amber-50 px-1.5 py-0.5 text-amber-800" title="Accumulator legs are treated as independent; correlated legs overstate the combined EV.">
        Independent-leg estimate
      </span>
    </div>
  );
}
