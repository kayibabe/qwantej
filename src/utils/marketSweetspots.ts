import type { FrameworkStatus } from '../framework/config.ts';
import type { MarketType } from '../types/fixtures.ts';
import type { ScoredPickRow } from './slateDesk.ts';
import { BTTS_SWEETSPOT_RULE } from './bttsSweetspot.ts';

/**
 * Sweet-spot rules for the Picks view, one per evaluated market family.
 *
 * Every rule has the same shape as the original BTTS rule: canonical
 * selection key(s), a model-probability floor, a decimal-odds band and a
 * positive derived edge (`modelProbability * odds - 1 > 0`). The UI and
 * filtering read only from this registry.
 *
 * Evidence comes from `scripts/sweetspot-lab.ts`, which reconstructs the
 * point-in-time framework assessment for every finished, pre-match-priced
 * fixture in the archive, keeps only app-eligible rows (finite framework edge,
 * i.e. `pFair !== null` and status not `INSUFFICIENT_DATA`) and evaluates rules
 * with the same flat-1u, fixture-clustered bootstrap method as
 * `scripts/sweet-spots.ts`. Archive window used for the notes below:
 * 2026-09-30..2026-12-28 (settled priced rows exist on 32 dates,
 * 2026-11-17..2026-12-27). Dev period ends 2026-12-17; lockbox is
 * 2026-12-18..2026-12-27.
 */
export type SweetspotMarketType = 'BTTS' | 'Goals' | 'Double Chance' | '1X2';

/**
 * Publication status shown next to the banner heading:
 * - `derived`: selected from the dev window and confirmed positive in lockbox.
 * - `provisional`: positive in dev and lockbox, but the sample/CI or strict
 *   publish bar is not strong enough to call it confirmed.
 * - `legacy`: pre-existing BTTS rule kept for compatibility; current archive
 *   evidence is negative.
 */
export type SweetspotRuleStatus = 'derived' | 'provisional' | 'legacy';

export type SweetspotRuleRow = Pick<
  ScoredPickRow,
  | 'marketType'
  | 'selectionKey'
  | 'modelProbability'
  | 'calibratedProbability'
  | 'usedProbability'
  | 'bookProbability'
  | 'odds'
  | 'frameworkStatus'
>;

export interface SweetspotBadZone {
  /** Selections the descriptive bad-zone clause applies to. */
  selectionKeys: readonly string[];
  isBadZone: (
    row: Pick<ScoredPickRow, 'modelProbability' | 'odds'>
  ) => boolean;
}

export interface MarketSweetspotRule {
  marketType: SweetspotMarketType;
  /** Publication status rendered next to the banner heading when not derived. */
  status: SweetspotRuleStatus;
  /** Banner heading. */
  bannerTitle: string;
  /** Rule title used in the rule summary sentence. */
  title: string;
  /** Short selection name used after the pick count in the banner. */
  selectionSummary: string;
  /** Canonical selection keys the rule admits. */
  selectionKeys: readonly string[];
  /** Minimum model probability, in percent. */
  minModelProbability: number;
  minOdds: number;
  maxOdds: number;
  requirePositiveDerivedEdge: boolean;
  /** Framework statuses that can never be a sweet spot (e.g. REJECTED). */
  excludedStatuses?: readonly FrameworkStatus[];
  /** Minimum used/calibrated probability minus fair book probability, percentage points. */
  minEdgeOverFairPct?: number;
  /** Descriptive losing band shown in the banner; never used as a filter. */
  badZone?: SweetspotBadZone;
  /** Derivation provenance and sample evidence for maintainers. */
  evidence: string;
}

export const MARKET_SWEETSPOT_RULES: Record<
  SweetspotMarketType,
  MarketSweetspotRule
> = {
  BTTS: {
    marketType: 'BTTS',
    status: 'legacy',
    bannerTitle: 'BTTS sweetspot',
    title: 'BTTS Yes',
    selectionSummary: 'Yes',
    selectionKeys: ['BTTS-YES'],
    minModelProbability: BTTS_SWEETSPOT_RULE.minFairPercent,
    minOdds: BTTS_SWEETSPOT_RULE.minOdds,
    maxOdds: BTTS_SWEETSPOT_RULE.maxOdds,
    requirePositiveDerivedEdge: BTTS_SWEETSPOT_RULE.requirePositiveDerivedEdge,
    excludedStatuses: ['REJECTED', 'INSUFFICIENT_DATA', 'SCREEN_ONLY'],
    minEdgeOverFairPct: 5,
    badZone: {
      selectionKeys: ['BTTS-YES'],
      isBadZone: (row) => {
        const fair = row.modelProbability;
        if (fair === null) return false;
        const odds = row.odds;
        return (
          odds >= 1.7 ||
          fair < 55 ||
          (fair >= 50 && fair < 60 && odds >= 1.5 && odds <= 1.8)
        );
      },
    },
    evidence:
      'Legacy baseline tightened after loss review. Raw archive rule was negative (n=82, ROI -12.5%, dev -11.1%, lockbox -14.0%). Guardrails now exclude rejected/screened rows, require calibrated/used EV > 0 and >=5pp edge over fair so overconfident raw BTTS probabilities do not surface as sweet spots.',
  },
  Goals: {
    marketType: 'Goals',
    status: 'derived',
    bannerTitle: 'Goals sweetspot',
    title: 'Goals Under 2.5',
    selectionSummary: 'Under 2.5',
    selectionKeys: ['GOALS-U2.5'],
    minModelProbability: 65,
    minOdds: 1.7,
    maxOdds: 2.2,
    requirePositiveDerivedEdge: true,
    excludedStatuses: ['REJECTED', 'INSUFFICIENT_DATA', 'SCREEN_ONLY'],
    evidence:
      'Derived: n=125, hit 56.8%, avg odds 1.92, ROI +8.3%, fixture-clustered 95% CI -8.3..+25.1; dev +12.9% (n=53), lockbox +4.9% (n=72); drop-top-5-fixtures ROI +3.6%; worst leave-one-competition-out ROI +6.2% across 69 competitions. All six plateau neighbours positive, but the interval still crosses zero. Rejected/screened rows are excluded defensively.',
  },
  'Double Chance': {
    marketType: 'Double Chance',
    status: 'derived',
    bannerTitle: 'Double Chance sweetspot',
    title: 'Double Chance X2',
    selectionSummary: 'X2',
    selectionKeys: ['DC-X2'],
    minModelProbability: 75,
    minOdds: 1.3,
    maxOdds: 1.7,
    requirePositiveDerivedEdge: true,
    excludedStatuses: ['REJECTED', 'INSUFFICIENT_DATA', 'SCREEN_ONLY'],
    evidence:
      'Derived: n=51, hit 80.4%, avg odds 1.46, ROI +17.4%, fixture-clustered 95% CI +1.1..+33.2; dev +24.3% (n=25), lockbox +10.7% (n=26); drop-top-5-fixtures ROI +10.6%; worst leave-one-competition-out ROI +14.9% across 40 competitions. All six plateau neighbours positive, but the lower CI bound is thin. Rejected/screened rows are excluded defensively.',
  },
  '1X2': {
    marketType: '1X2',
    status: 'provisional',
    bannerTitle: 'Match Result sweetspot',
    title: 'Match Result Away win',
    selectionSummary: 'Away win',
    selectionKeys: ['1X2-A'],
    minModelProbability: 50,
    minOdds: 1.7,
    maxOdds: 2.2,
    requirePositiveDerivedEdge: true,
    excludedStatuses: ['REJECTED', 'INSUFFICIENT_DATA', 'SCREEN_ONLY'],
    evidence:
      'Provisional (weakest derived rule): n=44, hit 61.4%, avg odds 1.98, ROI +21.4%, fixture-clustered 95% CI -6.9..+51.1; dev +35.6% (n=22), lockbox +7.1% (n=22); drop-top-5-fixtures ROI +7.9%; worst leave-one-competition-out ROI +14.1% across 36 competitions. Small sample and interval crosses zero; rejected/screened rows are excluded defensively.',
  },
};

const SWEETSPOT_MARKET_TYPES = Object.keys(
  MARKET_SWEETSPOT_RULES
) as SweetspotMarketType[];

function isSweetspotMarketType(value: string): value is SweetspotMarketType {
  return (SWEETSPOT_MARKET_TYPES as string[]).includes(value);
}

/** Rule for a Picks family filter, or null for markets with no rule. */
export function sweetspotRuleFor(
  marketType: MarketType | 'all' | string | null | undefined
): MarketSweetspotRule | null {
  if (!marketType || marketType === 'all') return null;
  return isSweetspotMarketType(marketType)
    ? MARKET_SWEETSPOT_RULES[marketType]
    : null;
}

function usedModelProbability(row: SweetspotRuleRow): number | null {
  const value = row.usedProbability ?? row.calibratedProbability ?? row.modelProbability;
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

export function isMarketSweetspotPick(
  row: SweetspotRuleRow,
  rule: MarketSweetspotRule
): boolean {
  if (row.marketType !== rule.marketType) return false;
  if (!rule.selectionKeys.includes(row.selectionKey)) return false;
  if (rule.excludedStatuses?.includes(row.frameworkStatus)) return false;
  const model = row.modelProbability;
  if (model === null || !Number.isFinite(model)) return false;
  if (model < rule.minModelProbability) return false;
  if (!Number.isFinite(row.odds)) return false;
  if (row.odds < rule.minOdds || row.odds > rule.maxOdds) return false;
  const used = usedModelProbability(row);
  if (rule.requirePositiveDerivedEdge) {
    if (used === null) return false;
    const edge = (used / 100) * row.odds - 1;
    if (!Number.isFinite(edge) || edge <= 0) return false;
  }
  if (typeof rule.minEdgeOverFairPct === 'number') {
    if (used === null || typeof row.bookProbability !== 'number' || !Number.isFinite(row.bookProbability)) {
      return false;
    }
    const edgeOverFair = used - row.bookProbability;
    if (!Number.isFinite(edgeOverFair) || edgeOverFair < rule.minEdgeOverFairPct) return false;
  }
  return true;
}

/** True when a row belongs to the rule's descriptive bad-zone clause. */
export function isSweetspotBadZonePick(
  row: SweetspotRuleRow,
  rule: MarketSweetspotRule
): boolean {
  const zone = rule.badZone;
  if (!zone) return false;
  if (row.marketType !== rule.marketType) return false;
  if (!zone.selectionKeys.includes(row.selectionKey)) return false;
  return zone.isBadZone(row);
}

export function marketSweetspotRuleLabel(rule: MarketSweetspotRule): string {
  const parts = [
    rule.title,
    `model >= ${rule.minModelProbability}%`,
    `decimal odds ${rule.minOdds.toFixed(2)}-${rule.maxOdds.toFixed(2)}`,
  ];
  if (rule.requirePositiveDerivedEdge) parts.push('used EV > 0');
  if (typeof rule.minEdgeOverFairPct === 'number' && rule.minEdgeOverFairPct > 0) {
    parts.push(`edge over fair >= ${rule.minEdgeOverFairPct}pp`);
  }
  if (rule.excludedStatuses?.includes('REJECTED')) parts.push('not rejected');
  return parts.join(' · ');
}
