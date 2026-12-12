import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import type { SelectionSummary } from "../../lib/api";

/**
 * Client-side accumulator slip, modelled on accatik's ticket builder: one leg
 * per match, market tiles toggle legs, and the slip survives reloads in
 * localStorage. Settlement is reconciled from freshly loaded selections when
 * the page loads them.
 */

export interface SlipLeg {
  prediction_id: number
  match_id: number
  home_team: string
  away_team: string
  competition: string
  kickoff_at: string
  market: string
  selection: string
  best_odds: number | null
  model_probability: number | null
  result: "won" | "lost" | "void" | null
}

const STORAGE_KEY = "qwantej_acca_slip_v1";
export const MAX_SLIP_LEGS = 10;

function loadStoredLegs(): SlipLeg[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "[]");
    return Array.isArray(parsed) ? parsed.filter((leg) => leg && typeof leg.prediction_id === "number") : [];
  } catch {
    return [];
  }
}

function storeLegs(legs: SlipLeg[]) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(legs));
  } catch {
    /* storage unavailable; the slip just does not persist */
  }
}

interface AccaSlipValue {
  legs: SlipLeg[]
  /** The prediction currently occupying this match's leg slot, if any. */
  legForMatch: (matchId: number) => SlipLeg | null
  isInSlip: (predictionId: number) => boolean
  /**
   * Add, remove or replace. A match holds one leg: picking a different market
   * on the same match swaps it, picking the active market removes it.
   */
  toggleLeg: (row: SelectionSummary) => "added" | "removed" | "replaced" | "full"
  removeLeg: (predictionId: number) => void
  /** Sync settled results for stored legs from freshly loaded selections. */
  reconcileResults: (rows: SelectionSummary[]) => void
  clear: () => void
}

const AccaSlipContext = createContext<AccaSlipValue | null>(null);

export function AccaSlipProvider({ children }: { children: ReactNode }) {
  const [legs, setLegs] = useState<SlipLeg[]>(loadStoredLegs);

  useEffect(() => {
    storeLegs(legs);
  }, [legs]);

  const legForMatch = useCallback(
    (matchId: number) => legs.find((leg) => leg.match_id === matchId) ?? null,
    [legs],
  );

  const isInSlip = useCallback(
    (predictionId: number) => legs.some((leg) => leg.prediction_id === predictionId),
    [legs],
  );

  const toggleLeg = useCallback((row: SelectionSummary): "added" | "removed" | "replaced" | "full" => {
    let outcome: "added" | "removed" | "replaced" | "full" = "added";
    setLegs((current) => {
      const existing = current.find((leg) => leg.match_id === row.match_id);
      if (existing && existing.prediction_id === row.prediction_id) {
        outcome = "removed";
        return current.filter((leg) => leg.prediction_id !== row.prediction_id);
      }
      if (!existing && current.length >= MAX_SLIP_LEGS) {
        outcome = "full";
        return current;
      }
      outcome = existing ? "replaced" : "added";
      const leg: SlipLeg = {
        prediction_id: row.prediction_id,
        match_id: row.match_id,
        home_team: row.home_team,
        away_team: row.away_team,
        competition: row.competition,
        kickoff_at: row.kickoff_at,
        market: row.market,
        selection: row.selection,
        best_odds: row.best_odds ?? null,
        model_probability: row.model_probability ?? null,
        result: row.result ?? null,
      };
      return existing
        ? current.map((leg0) => (leg0.match_id === row.match_id ? leg : leg0))
        : [...current, leg];
    });
    return outcome;
  }, []);

  const removeLeg = useCallback((predictionId: number) => {
    setLegs((current) => current.filter((leg) => leg.prediction_id !== predictionId));
  }, []);

  const reconcileResults = useCallback((rows: SelectionSummary[]) => {
    if (rows.length === 0) return;
    setLegs((current) => {
      const byPrediction = new Map(rows.map((row) => [row.prediction_id, row]));
      let changed = false;
      const next = current.map((leg) => {
        if (leg.result) return leg;
        const row = byPrediction.get(leg.prediction_id);
        if (!row || !row.result) return leg;
        changed = true;
        return { ...leg, result: row.result, best_odds: row.best_odds ?? leg.best_odds };
      });
      return changed ? next : current;
    });
  }, []);

  const clear = useCallback(() => setLegs([]), []);

  const value = useMemo<AccaSlipValue>(
    () => ({ legs, legForMatch, isInSlip, toggleLeg, removeLeg, reconcileResults, clear }),
    [legs, legForMatch, isInSlip, toggleLeg, removeLeg, reconcileResults, clear],
  );

  return <AccaSlipContext.Provider value={value}>{children}</AccaSlipContext.Provider>;
}

/** Outside a provider the slip is inert: tiles render but toggles do nothing. */
const INERT_ACCA_SLIP: AccaSlipValue = {
  legs: [],
  legForMatch: () => null,
  isInSlip: () => false,
  toggleLeg: () => "removed",
  removeLeg: () => undefined,
  reconcileResults: () => undefined,
  clear: () => undefined,
};

export function useAccaSlip(): AccaSlipValue {
  // A missing provider keeps match cards renderable anywhere (tests, previews);
  // only pages that wrap their content in AccaSlipProvider get a live slip.
  return useContext(AccaSlipContext) ?? INERT_ACCA_SLIP;
}

/** Feed freshly loaded selections into the slip so stored legs pick up results. */
export function SlipReconciler({ rows }: { rows: SelectionSummary[] }) {
  const { reconcileResults } = useAccaSlip();
  useEffect(() => {
    reconcileResults(rows);
  }, [rows, reconcileResults]);
  return null;
}

/** Independent-leg accumulator maths, as on accatik's ticket slip. */
export function slipSummary(legs: SlipLeg[]) {
  const priced = legs.filter((leg) => leg.best_odds != null && Number.isFinite(leg.best_odds) && leg.best_odds > 1);
  const combinedOdds = priced.reduce((product, leg) => product * (leg.best_odds as number), 1);
  const withProbability = legs.filter((leg) => leg.model_probability != null && Number.isFinite(leg.model_probability));
  const combinedProbability = withProbability.reduce((product, leg) => product * (leg.model_probability as number), 1);
  const settled = legs.filter((leg) => leg.result === "won" || leg.result === "lost" || leg.result === "void");
  const won = settled.filter((leg) => leg.result === "won").length;
  const lost = settled.filter((leg) => leg.result === "lost").length;
  const voided = settled.filter((leg) => leg.result === "void").length;
  // A partial ticket only pays out when every non-void leg won.
  const ticketResult: "won" | "lost" | "void" | "pending" | null = settled.length === 0 && legs.length === 0 ? null
    : voided === legs.length ? "void"
    : lost > 0 ? "lost"
    : won + voided === legs.length ? "won"
    : "pending";
  return {
    combinedOdds: priced.length === legs.length && legs.length > 0 ? combinedOdds : null,
    combinedProbability: withProbability.length === legs.length && legs.length > 0 ? combinedProbability : null,
    expectedValue:
      priced.length === legs.length && legs.length > 0 && withProbability.length === legs.length
        ? combinedOdds * combinedProbability - 1
        : null,
    missingPrices: legs.length - priced.length,
    missingProbabilities: legs.length - withProbability.length,
    ticketResult,
  };
}
