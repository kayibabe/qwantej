import type { ScoredPickRow } from './slateDesk.ts';

/**
 * BTTS sweetspot rule (single source of truth).
 *
 * Derived from settled BTTS Yes analysis and intended to be tuned as new
 * settled data changes. Keep UI and filtering logic reading from this config.
 */
export type BttsSweetspotRule = {
  selection: 'yes' | 'no';
  minFairPercent: number;
  minOdds: number;
  maxOdds: number;
  requirePositiveDerivedEdge: boolean;
};

export const BTTS_SWEETSPOT_RULE: BttsSweetspotRule = {
  selection: 'yes',
  minFairPercent: 65,
  minOdds: 1.3,
  maxOdds: 1.5,
  requirePositiveDerivedEdge: true,
};

export function derivedEdge(row: Pick<ScoredPickRow, 'modelProbability' | 'odds'>): number | null {
  const fair = row.modelProbability;
  const odds = row.odds;
  if (fair === null || !Number.isFinite(odds) || odds <= 0) return null;
  return (fair / 100) * odds - 1;
}

export function isBttsSweetspotPick(
  row: Pick<ScoredPickRow, 'marketType' | 'selectionLabel' | 'modelProbability' | 'odds'>,
  rule: BttsSweetspotRule = BTTS_SWEETSPOT_RULE,
): boolean {
  if (row.marketType !== 'BTTS') return false;
  const label = (row.selectionLabel || '').toLowerCase();
  if (rule.selection === 'yes' && !label.includes('yes')) return false;
  if (rule.selection === 'no' && !label.includes('no')) return false;

  const fair = row.modelProbability;
  const odds = row.odds;
  if (fair === null || !Number.isFinite(odds)) return false;
  if (fair < rule.minFairPercent) return false;
  if (odds < rule.minOdds || odds > rule.maxOdds) return false;

  const edge = derivedEdge({ modelProbability: fair, odds });
  if (rule.requirePositiveDerivedEdge && (edge === null || edge <= 0)) return false;
  return true;
}

export function bttsSweetspotRuleLabel(rule: BttsSweetspotRule = BTTS_SWEETSPOT_RULE): string {
  const parts = [
    `BTTS ${rule.selection === 'yes' ? 'Yes' : 'No'}`,
    `model/fair >= ${rule.minFairPercent}%`,
    `decimal odds ${rule.minOdds.toFixed(2)}-${rule.maxOdds.toFixed(2)}`,
  ];
  if (rule.requirePositiveDerivedEdge) parts.push('derived edge > 0');
  return parts.join(' · ');
}
