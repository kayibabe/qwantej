import type { AccaStrategy, MarketTicketTierId } from '../types/fixtures.ts';

/**
 * Ticket shapes are the product-level answer to the accumulator maths:
 * every extra leg multiplies the bookmaker's margin, so the old 6- and 8-leg
 * presets needed a far higher hit rate than their own de-vigged chance could
 * support. The model presets now name a target band rather than a leg count:
 * the builder stops when the target is reached, and the structural guard keeps
 * advising when that takes more legs than the evidence supports.
 *
 * Each preset fixes the strategy as well as the target, so a shape is one
 * coherent way of reading the slate rather than three independent controls.
 *
 * The old `lottery` (High-Yield) preset was removed: settled shadow history
 * showed -61.5% ROI over 190 tickets (t = -5.7). The id stays in the type so
 * archived tickets with that shape keep their identity.
 */
export type TicketShapeId =
  | 'safe'
  | 'balanced'
  | 'value'
  | 'lottery'
  | 'market-conservative'
  | 'market-balanced';

export interface TicketShape {
  id: TicketShapeId;
  label: string;
  /** Combined odds the builder aims for. */
  targetOdds: number;
  /**
   * Leg ceiling for shapes that are a fixed market-priced portfolio. Model
   * shapes leave this open: the target decides how many legs are needed.
   */
  maxLegs?: number;
  strategy: AccaStrategy;
  /**
   * Set for the market-priced tier presets ported from QwantEj. They are
   * built server-side from de-vigged prices with no model-edge gate.
   */
  marketTier?: MarketTicketTierId;
  description: string;
}

export const TICKET_SHAPES: ReadonlyArray<TicketShape> = [
  {
    id: 'safe',
    label: 'Safe · 3.50+',
    targetOdds: 3.5,
    strategy: 'favorites',
    description:
      'Short-priced favourites aimed at a 3.50+ combined price. 2–5 legs; every leg must clear the hard EV gate and the ticket needs ~20%+ joint chance and +5% EV.',
  },
  {
    id: 'balanced',
    label: 'Balanced · 5.00+',
    targetOdds: 5.0,
    strategy: 'balanced',
    description:
      'Mid-priced picks aimed at 5.00+ using 2–5 legs, each clearing the hard leg-EV gate, with joint probability and fair odds disclosed on every ticket.',
  },
  {
    id: 'value',
    label: 'Value · 10.00+ (lottery)',
    targetOdds: 10.0,
    strategy: 'goals',
    description:
      'High-odds short-ticket lottery request aimed at 10.00+ from at most 3 legs. The builder never pads the ticket with extra legs to chase the price; anything below 20% joint probability is labelled a small lottery ticket with a 0.25% bankroll cap, not a recommendation.',
  },
  {
    id: 'market-conservative',
    label: 'Market Conservative · 3 legs',
    targetOdds: 2.0,
    maxLegs: 3,
    strategy: 'probability',
    marketTier: 'conservative',
    description:
      'Market-priced 3-leg ticket: combined odds 2.00–2.60 from de-vigged prices, legs 1.20–1.65. Disclosed likely-winners pick; no edge is claimed and expected return is normally negative because every leg pays bookmaker margin.',
  },
  {
    id: 'market-balanced',
    label: 'Market Balanced · 3 legs',
    targetOdds: 3.0,
    maxLegs: 3,
    strategy: 'probability',
    marketTier: 'balanced',
    description:
      'Market-priced 3-leg ticket: combined odds 3.00–4.00 from de-vigged prices, legs 1.25–2.30. Disclosed likely-winners pick; no edge is claimed and expected return is normally negative because every leg pays bookmaker margin.',
  },
];

/** The preset matching the current controls exactly, if any. */
export function matchTicketShape(
  strategy: AccaStrategy,
  targetOdds: number,
  marketTier: MarketTicketTierId | null = null
): TicketShape | null {
  return (
    TICKET_SHAPES.find(
      (shape) =>
        (shape.marketTier ?? null) === (marketTier ?? null) &&
        shape.strategy === strategy &&
        Math.abs(shape.targetOdds - targetOdds) < 0.001
    ) ?? null
  );
}
