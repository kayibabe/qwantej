/**
 * Plain-language phrases shared by the match card, the brief and the market
 * grid.
 *
 * The rule behind this module: every number stays, but it is stated as a
 * consequence a bettor can act on (minimum odds, expected return per unit,
 * effect on the ticket) rather than as engine shorthand (pp, stress, λ, n=).
 * Definitions that explain a metric live in `METRIC_INFO` in `uiTone.ts`;
 * this file holds the sentence fragments the surfaces reuse.
 */
export const PLAIN_COPY = {
  /** Always used in front of a Won / Lost / Void chip, whatever the line. */
  resultPrefix: 'Result',
  verifyPrices: 'Check the price with your bookmaker before betting.',
  archivedSnapshot:
    'Archived snapshot: the numbers we used before kickoff, not today’s prices.',
  separateBet: 'A separate bet, not a hedge',
  contextOnly: 'Context only, not a recommendation',
  showNumbers: 'Show the numbers',
  hideNumbers: 'Hide the numbers',
  showDetails: 'Why?',
  whatIfAdded: 'What this would do to your ticket',
  priceChecked: 'Price checked',
} as const;

/** "3+ cards" for the 2.5 card line, "4+ cards" for 3.5, and so on. */
export function cardsThresholdLabel(line: number): string {
  const threshold = Math.floor(line) + 1;
  return `${threshold}+ cards`;
}

/** One-line reader-facing definition for the confidence chip. */
export const CONFIDENCE_TITLE =
  'How much evidence stands behind the rating (sample size, odds freshness, market calibration) — not the chance of winning.';

/** One-line reader-facing definition for a percentage-point edge. */
export const EDGE_TITLE =
  'A difference between two chances, in percentage points: 1 point = 1% of probability.';

/** One-line reader-facing definition for expected return. */
export const EXPECTED_RETURN_TITLE =
  'The average profit or loss per unit staked if this price were taken many times: chance × odds − 1. Positive means the price is worth taking.';

/** One-line reader-facing definition for the cautious estimate. */
export const CAUTIOUS_TITLE =
  'Expected return after trimming our edge toward the market price — a pessimistic version of the same number.';

/**
 * The card's metrics in plain words. Rendered as a visible glossary in the
 * brief, because a tooltip is not a definition on a phone.
 */
export const CARD_GLOSSARY: ReadonlyArray<{ term: string; meaning: string }> = [
  {
    term: 'Our rating',
    meaning: 'Our own model’s chance that this selection wins.',
  },
  {
    term: 'Market fair',
    meaning: 'The bookmaker’s chance with its margin removed.',
  },
  {
    term: 'Odds imply',
    meaning: 'The chance the quoted price assumes, margin included.',
  },
  {
    term: 'Minimum odds we’d need',
    meaning:
      'One divided by our rating. Below this price the bet loses money on average.',
  },
  { term: 'Expected return', meaning: EXPECTED_RETURN_TITLE },
  { term: 'Cautious estimate', meaning: CAUTIOUS_TITLE },
  { term: 'Edge (points)', meaning: EDGE_TITLE },
  { term: 'Confidence', meaning: CONFIDENCE_TITLE },
  {
    term: 'Chance band',
    meaning:
      'Win-chance band of the market a provider line points at: High 70%+, Solid 52–70%, Moderate 38–52%, Speculative below 38%. It is not a quality score.',
  },
  {
    term: 'Expected cards',
    meaning:
      'The model’s average total cards (yellow + red) for the match, not a guarantee.',
  },
  {
    term: 'Usually X–Y',
    meaning:
      'The central 80% range: most matches land between these card totals.',
  },
  {
    term: 'Archive average',
    meaning:
      'No referee, competition or team card history matched this match, so the shared archive average is shown. Every such match gets the same line.',
  },
  {
    term: 'Not yet validated',
    meaning:
      'The model has not beaten a constant average on a holdout yet, so the lines are context, not a match forecast.',
  },
];
