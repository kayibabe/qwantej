import type {
  AccaLeg,
  DeepAnalysisResponse,
  Fixture,
  MarketOption,
  MarketType,
  ModelProbabilities,
  PickRecordsResponse,
  SettlementStatus,
} from '../../types/fixtures.ts';
import type { ModelComparisonRow } from './types.ts';
import type { RefereeHistorySummary } from '../../types/referee.ts';
import type { RecommendedAngle } from '../../utils/recommendedAngle.ts';
import type { AngleFilter } from '../../utils/slateFilters.ts';
import type { TicketImpact, ValueVerdict } from '../../utils/valueVerdict.ts';
import { marketProbability } from '../../utils/probability.ts';

/** Shared by the angle, cover and note confidence chip rows. */
export const CONFIDENCE_FILTER_LABELS: Record<AngleFilter, string> = {
  all: 'All',
  High: 'High',
  Solid: 'Solid',
  Moderate: 'Moderate',
  Speculative: 'Speculative',
};

export function marketTypeShortLabel(type: MarketType): string {
  switch (type) {
    case 'Double Chance':
      return 'DC';
    case 'Draw No Bet':
      return 'DNB';
    default:
      return type;
  }
}

export function formatArchiveTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString('en-GB', {
    dateStyle: 'medium',
    timeStyle: 'short',
  });
}

/** API-Football's model percentage for a 1X2 side, when it published one. */
export function modelPercentFor(
  market: MarketOption,
  probabilities?: ModelProbabilities
): number | null {
  if (!probabilities) return null;
  if (market.id.endsWith('1x2-h')) return probabilities.home;
  if (market.id.endsWith('1x2-d')) return probabilities.draw;
  if (market.id.endsWith('1x2-a')) return probabilities.away;
  return null;
}

/** De-vigged book vs API-Football model, side by side on the 1X2 trio. */
export function modelComparisonRows(fixture: Fixture): ModelComparisonRow[] {
  const probabilities = fixture.modelProbabilities;
  if (!probabilities) return [];

  const sides: Array<{ suffix: string; label: string; model: number | null }> = [
    { suffix: '1x2-h', label: 'Home', model: probabilities.home },
    { suffix: '1x2-d', label: 'Draw', model: probabilities.draw },
    { suffix: '1x2-a', label: 'Away', model: probabilities.away },
  ];

  const rows: ModelComparisonRow[] = [];
  for (const side of sides) {
    if (side.model === null) continue;
    const market = fixture.markets.find((m) => m.id.endsWith(side.suffix));
    if (!market) continue;
    rows.push({
      label: side.label,
      book: marketProbability(market),
      model: side.model,
    });
  }
  return rows;
}

/** Everything a fixture card needs, derived once by the board. */
export interface FixtureCardModel {
  fixture: Fixture;
  isExpanded: boolean;
  activeLeg: AccaLeg | null;
  displayMarkets: MarketOption[];
  /** Priced outcomes available before type, probability and price filters. */
  marketPoolSize: number;
  tableMarkets: MarketOption[];
  deepAnalysis: DeepAnalysisResponse | undefined;
  isAnalyzing: boolean;
  analysisError: string | undefined;
  homeForm: string;
  awayForm: string;
  hasScore: boolean;
  hasHalftime: boolean;
  pickMarket: MarketOption | null;
  pickLabel: string;
  /** Past-tense state for the score line; never repeats the inline score. */
  matchState: string | null;
  angle: RecommendedAngle | null;
  valueVerdict: ValueVerdict;
  /** Combined EV and dependence review for the current ticket. */
  ticketImpact: TicketImpact | null;
  angleOutcome: SettlementStatus | null;
  coverOutcome: SettlementStatus | null;
  analystNote: string | null;
  noteBand: string | null;
  noteOutcome: SettlementStatus | null;
  /**
   * Settled result of the market `fixture.modelAdvice` names, so the card's
   * "1X2 model favours" line carries the same Won/Lost/Void qualifier as the
   * angle and the note. Null before kickoff and when the advice cannot be
   * mapped to a single priced market.
   */
  modelAdviceOutcome: SettlementStatus | null;
  /** Weekly exposure left after this matchday's slate controls ran. */
  weeklyExposure: { remainingUnits: number; maxUnits: number } | null;
  shortestPrice: MarketOption | null;
  isPreMatch: boolean;
  isSettled: boolean;
  modelEdge: { points: number; side: string } | null;
  showModelEdge: boolean;
  marketChipsActive: boolean;
  /** Card history for this fixture's referee, when the slate shipped one. */
  refereeSummary?: RefereeHistorySummary | null;
}

export interface ActiveFilterChip {
  key: string;
  label: string;
  clear: () => void;
}

export type { PickRecordsResponse, ModelComparisonRow };
