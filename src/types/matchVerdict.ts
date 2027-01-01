import type { ConfidenceClass, FrameworkStatus, ReasonCode } from '../framework/config.ts';

export type MatchVerdictAction = 'act' | 'watch' | 'pass';

export interface MatchVerdictReason {
  code: string;
  text: string;
  tone: 'good' | 'warn' | 'bad' | 'neutral';
}

export interface MatchVerdictSignal {
  key: string;
  label: string;
  /** Fraction (0..1) or null when unavailable. */
  value: number | null;
  note?: string;
}

export type MatchVerdictFlagSeverity = 'info' | 'warn' | 'block';

/**
 * Structured context flag. Flags can only downgrade/hold a verdict; they never
 * create a pick. `blocksAction=true` means the flag forces Pass/Watch.
 */
export interface MatchVerdictFlag {
  code: string;
  label: string;
  detail: string;
  severity: MatchVerdictFlagSeverity;
  /** When true, this flag vetoes Act. */
  blocksAction: boolean;
  source: string;
  observedAt: string | null;
}

/** Optional constrained LLM narrative. Never a probability source. */
export interface MatchVerdictNarrative {
  provider: string;
  text: string;
  generatedAt: string;
  /** Evidence items the narrative was allowed to cite. */
  citations: Array<{ label: string; value: string }>;
}

export interface MatchVerdictTopPick {
  marketId: string;
  selectionKey: string;
  label: string;
  marketType: string;
  odds: number;
  edgePts: number | null;
  ev: number | null;
  evStress: number | null;
  pModel: number | null;
  pFair: number | null;
  confidence: ConfidenceClass | null;
  frameworkStatus: FrameworkStatus | null;
  reasonCodes: ReasonCode[];
}

export interface MarketAdviceCandidate {
  marketId: string;
  selectionKey: string;
  label: string;
  marketType: string;
  odds: number;
  edgePts: number | null;
  evStress: number | null;
  confidence: ConfidenceClass | null;
  status: FrameworkStatus | null;
  score: number;
  why: string[];
  whyNot: string[];
}

export interface MatchVerdictMarketAdvice {
  bestValue: MarketAdviceCandidate | null;
  safest: MarketAdviceCandidate | null;
  bestLine: MarketAdviceCandidate | null;
  conflicts: string[];
  timing: { action: 'bet_now' | 'wait' | 'pass'; detail: string } | null;
  reliability: string[];
  candidates: MarketAdviceCandidate[];
}

export interface MatchVerdict {
  action: MatchVerdictAction;
  /** Human label: Act / Watch / Pass. */
  label: string;
  /** 0..100 internal score for ordering/debugging, not a win probability. */
  score: number;
  /** 0..1 confidence in the decision, not outcome probability. */
  confidence: number;
  headline: string;
  summary: string;
  reasons: MatchVerdictReason[];
  risks: MatchVerdictReason[];
  flags: MatchVerdictFlag[];
  topPick: MatchVerdictTopPick | null;
  signals: MatchVerdictSignal[];
  marketAdvice?: MatchVerdictMarketAdvice;
  narrative: MatchVerdictNarrative | null;
  modelVersion: string;
  /** ISO timestamp when this verdict was computed, or null for pure replay. */
  generatedAt: string | null;
}

export const MATCH_VERDICT_MODEL_VERSION = 'match-verdict-1.0';
