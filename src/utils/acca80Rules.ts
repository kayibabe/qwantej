export interface Acca80Rule {
  key: string;
  label: string;
  marketType: 'Goals' | 'Double Chance' | 'BTTS' | '1X2' | 'Draw No Bet';
  minOdds: number;
  maxOdds: number;
  minHitRate: number;
  minPicks: number;
  note: string;
}

export const ACCA80_RULES: Acca80Rule[] = [
  { key: 'GOALS-U4.5', label: 'Under 4.5 Goals', marketType: 'Goals', minOdds: 1.15, maxOdds: 1.25, minHitRate: 80, minPicks: 200, note: 'Strongest 80%+ window; holds up to 1.25.' },
  { key: 'GOALS-U3.5', label: 'Under 3.5 Goals', marketType: 'Goals', minOdds: 1.15, maxOdds: 1.20, minHitRate: 80, minPicks: 200, note: '80%+ only in low-odds band.' },
  { key: 'GOALS-O1.5', label: 'Over 1.5 Goals', marketType: 'Goals', minOdds: 1.15, maxOdds: 1.20, minHitRate: 80, minPicks: 200, note: 'Drops below 80% above 1.20.' },
  { key: 'DC-12', label: '12 (Home or Away)', marketType: 'Double Chance', minOdds: 1.15, maxOdds: 1.20, minHitRate: 80, minPicks: 200, note: 'High volume but weaker ROI.' },
  { key: 'GOALS-2H-O0.5', label: 'Over 0.5 Goals (2nd Half)', marketType: 'Goals', minOdds: 1.15, maxOdds: 1.20, minHitRate: 80, minPicks: 200, note: '80%+ in 1.15-1.20 band.' },
  { key: 'GOALS-2H-U2.5', label: 'Under 2.5 Goals (2nd Half)', marketType: 'Goals', minOdds: 1.15, maxOdds: 1.20, minHitRate: 80, minPicks: 200, note: '80%+ in 1.15-1.20 band.' },
];
