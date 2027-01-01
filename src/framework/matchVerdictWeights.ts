export interface MatchVerdictWeights {
  minEdgePtsForAct: number;
  minEvStressForAct: number;
  minScoreForAct: number;
  minScoreForWatch: number;
  stalePricePenalty: number;
  oldPricePenalty: number;
  unknownPricePenalty: number;
}

export const DEFAULT_MATCH_VERDICT_WEIGHTS: MatchVerdictWeights = {
  minEdgePtsForAct: 0,
  minEvStressForAct: 0,
  minScoreForAct: 60,
  minScoreForWatch: 40,
  stalePricePenalty: 25,
  oldPricePenalty: 5,
  unknownPricePenalty: 5,
};

export interface MatchVerdictWeightsEvidence {
  settledSamples: number;
  avgClvPct: number | null;
  brierImprovement: number | null;
}

export const MIN_LEARNED_WEIGHT_SAMPLES = 200;

/**
 * Learned weights are only used when archived settled evidence is strong enough.
 * Otherwise defaults are returned.
 */
export function resolveMatchVerdictWeights(
  learned: Partial<MatchVerdictWeights> | null | undefined,
  evidence: MatchVerdictWeightsEvidence | null | undefined
): { weights: MatchVerdictWeights; source: 'default' | 'learned' } {
  const enoughSamples = (evidence?.settledSamples ?? 0) >= MIN_LEARNED_WEIGHT_SAMPLES;
  const clvOk = (evidence?.avgClvPct ?? -Infinity) > 0;
  const brierOk = (evidence?.brierImprovement ?? -Infinity) > 0;
  if (learned && enoughSamples && (clvOk || brierOk)) {
    return { weights: { ...DEFAULT_MATCH_VERDICT_WEIGHTS, ...learned }, source: 'learned' };
  }
  return { weights: DEFAULT_MATCH_VERDICT_WEIGHTS, source: 'default' };
}
