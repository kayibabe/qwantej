import type { AiDeskTicketFilters } from '../types/fixtures.ts';

const MARKET_TOKENS: Record<string, string> = {
  all: 'All markets',
  '1X2': '1X2',
  Goals: 'Goals',
  BTTS: 'BTTS',
  'Double Chance': 'Double chance',
  'Draw No Bet': 'Draw no bet',
};

const RISK_TOKENS: Record<AiDeskTicketFilters['riskMode'], string> = {
  conservative: 'Conservative',
  balanced: 'Balanced',
  aggressive: 'Wide',
};

/** Short, stable tokens for the AI Desk filter name. */
export function aiDeskFilterTokens(filters: AiDeskTicketFilters): string[] {
  const market =
    MARKET_TOKENS[filters.market] ??
    (filters.market.trim() || 'All markets');
  const competition =
    filters.competition.trim() === '' || filters.competition === 'all'
      ? 'All competitions'
      : filters.competition.trim();
  const risk = RISK_TOKENS[filters.riskMode];
  const score = Number.isFinite(filters.minScore)
    ? Math.round(filters.minScore)
    : 0;
  return [market, competition, risk, `Score ≥${score}`];
}

/**
 * Name carried from AI Desk "Add all to slip" into Ticket Review and Saved
 * Slips. The prefix keeps it readable by originFromTicketName; the rest
 * records the active filters so filtered slips can be compared later.
 */
export function aiDeskSlipName(filters: AiDeskTicketFilters): string {
  return `AI Desk · ${aiDeskFilterTokens(filters).join(' · ')}`;
}
