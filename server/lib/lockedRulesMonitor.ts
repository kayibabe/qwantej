import type { Fixture } from '../../src/types/fixtures.ts';
import {
  evaluateMarketSettlement,
  isDecidedSettlement,
  marketSettlementMetrics,
} from '../../src/utils/accaMath.ts';
import { resolveMarketSelection } from '../../src/utils/marketSelection.ts';
import { isPriced } from '../../src/utils/pickResolver.ts';
import { isStrictPrematchPrice } from '../../src/utils/priceQuality.ts';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { listArchivedSlateDates, readArchivedSlate } from './slateArchive.ts';

export const LOCKED_RULES_VERSION = 'v1-2026-12-31';

export const LOCKED_RULE_MARKETS = {
  'Over 1.5 Goals': { minHitRate: 72, minOdds: 1.25 },
  'Under 4.5 Goals': { minHitRate: 72, minOdds: 1.25 },
} as const;

const TOP5_LEAGUE_IDS = new Set([39, 140, 78, 135, 61]); // EPL, La Liga, Bundesliga, Serie A, Ligue 1

type LockedMarketLabel = keyof typeof LOCKED_RULE_MARKETS;

interface FrameworkDecision {
  fixtureId: string;
  homeTeam: string;
  awayTeam: string;
  selectionKey: string;
  status: string;
  confidence: string;
  edge: number | null;
  ev: number | null;
  reasonCodes?: string[];
}

export interface LockedRuleLeg {
  dateIso: string;
  fixtureId: string;
  homeTeam: string;
  awayTeam: string;
  competition: string;
  kickoffTime: string;
  marketLabel: LockedMarketLabel;
  selectionKey: string;
  odds: number;
  bookmaker: string;
  xgHome: number;
  xgAway: number;
  totalXg: number;
  minXg: number;
  xgGap: number;
  ruleVersion: string;
  // settlement
  settled: boolean;
  won: boolean | null;
  score: string | null;
  totalGoals: number | null;
  // framework signal (value)
  fwStatus: string;
  fwConfidence: string;
  fwEdge: number | null;
  fwEv: number | null;
  fwReasons: string[];
}

export interface LockedRulesDaySummary {
  dateIso: string;
  picks: number;
  settled: number;
  wins: number;
  losses: number;
  hitRate: number | null;
  avgOdds: number | null;
  roi: number | null;
  pnl: number;
  pending: number;
  ruleVersion: string;
}

export interface LockedRulesMonitorResponse {
  ruleVersion: string;
  fromDate: string | null;
  toDate: string | null;
  days: LockedRulesDaySummary[];
  legs: LockedRuleLeg[];
  totals: LockedRulesDaySummary;
}

function norm(s: string): string {
  return (s || '').normalize('NFC').toLowerCase().replace(/[^a-z0-9 ]/g, '').trim();
}

function leagueRisk(competition: string): 'friendly' | 'small-volatile' | null {
  const c = (competition || '').toLowerCase();
  if (c.includes('friendl')) return 'friendly';
  if (c === 'pro league') return 'small-volatile';
  return null;
}

function round1(v: number): number { return Math.round(v * 10) / 10; }
function round2(v: number): number { return Math.round(v * 100) / 100; }

async function readFrameworkDecisions(dateIso: string): Promise<FrameworkDecision[]> {
  const file = path.join(process.cwd(), 'data', 'framework-decisions', `${dateIso}.json`);
  try {
    const raw = await readFile(file, 'utf8');
    const parsed = JSON.parse(raw) as { decisions?: FrameworkDecision[] };
    return Array.isArray(parsed.decisions) ? parsed.decisions : [];
  } catch {
    return [];
  }
}

function findDecision(decisions: FrameworkDecision[], f: Fixture, selectionKey: string): FrameworkDecision | null {
  const h = norm(f.homeTeam).slice(0, 8);
  const a = norm(f.awayTeam).slice(0, 6);
  return decisions.find((x) =>
    norm(x.homeTeam).includes(h) && norm(x.awayTeam).includes(a) && x.selectionKey === selectionKey
  ) ?? null;
}

function getBestMarket(f: Fixture, label: LockedMarketLabel) {
  const ms = (f.allMarkets ?? f.markets ?? []).filter((m) => m.label === label && isPriced(m));
  if (ms.length === 0) return null;
  return ms.sort((a, b) => (b.odds ?? 0) - (a.odds ?? 0))[0];
}

function selectionKeyFor(label: LockedMarketLabel): string {
  return label === 'Over 1.5 Goals' ? 'GOALS-O1.5' : 'GOALS-U4.5';
}

function passesRules(f: Fixture, label: LockedMarketLabel, odds: number, xgH: number, xgA: number): boolean {
  const totalXg = xgH + xgA;
  const minXg = Math.min(xgH, xgA);
  const gap = Math.abs(xgH - xgA);
  const cfg = LOCKED_RULE_MARKETS[label];
  if (odds < cfg.minOdds) return false;
  if (leagueRisk(f.competition)) return false;
  if (label === 'Over 1.5 Goals') {
    if (minXg < 0.8) return false;
    if (totalXg < 2.0) return false;
    if (odds < 1.35 && totalXg < 2.2) return false;
    if (gap >= 1.3 && minXg < 1.0) return false;
  }
  if (label === 'Under 4.5 Goals') {
    const isTop5 = TOP5_LEAGUE_IDS.has(Number(f.leagueId));
    if (totalXg >= 3.5) return false;
    if (isTop5 && totalXg >= 3.0) return false;
    if (isTop5 && totalXg >= 2.6 && odds < 1.45) return false;
  }
  return true;
}

export function collectLockedRulesFromFixtures(
  dateIso: string,
  fixtures: Fixture[],
  decisions: FrameworkDecision[]
): LockedRuleLeg[] {
  const legs: LockedRuleLeg[] = [];

  for (const f of fixtures) {
    const xgH = f.modelXgHome;
    const xgA = f.modelXgAway;
    const hasXg = Number.isFinite(xgH) && Number.isFinite(xgA) && ((xgH as number) > 0 || (xgA as number) > 0);
    if (!hasXg) continue;
    const h = xgH as number;
    const a = xgA as number;
    const totalXg = h + a;
    const minXg = Math.min(h, a);
    const xgGap = Math.abs(h - a);

    for (const label of Object.keys(LOCKED_RULE_MARKETS) as LockedMarketLabel[]) {
      const m = getBestMarket(f, label);
      if (!m || m.odds == null) continue;
      if (!passesRules(f, label, m.odds, h, a)) continue;

      const selKey = selectionKeyFor(label);
      const fd = findDecision(decisions, f, selKey);
      const status = evaluateMarketSettlement(f, m);
      const decided = isDecidedSettlement(status);
      const metrics = decided ? marketSettlementMetrics(status, m.odds, 1) : null;
      const score = f.score?.home != null && f.score?.away != null ? `${f.score.home}-${f.score.away}` : null;
      const totalGoals = f.score?.home != null && f.score?.away != null ? f.score.home + f.score.away : null;

      legs.push({
        dateIso,
        fixtureId: f.id,
        homeTeam: f.homeTeam,
        awayTeam: f.awayTeam,
        competition: f.competition,
        kickoffTime: f.kickoffTime,
        marketLabel: label,
        selectionKey: selKey,
        odds: m.odds,
        bookmaker: m.bookmaker ?? '',
        xgHome: h,
        xgAway: a,
        totalXg,
        minXg,
        xgGap,
        ruleVersion: LOCKED_RULES_VERSION,
        settled: decided,
        won: decided ? (metrics!.wins > 0) : null,
        score,
        totalGoals,
        fwStatus: fd?.status ?? 'NO_DECISION',
        fwConfidence: fd?.confidence ?? '-',
        fwEdge: fd?.edge ?? null,
        fwEv: fd?.ev ?? null,
        fwReasons: fd?.reasonCodes ?? [],
      });
    }
  }

  return legs;
}

export async function collectLockedRulesForDate(dateIso: string): Promise<LockedRuleLeg[]> {
  const slate = await readArchivedSlate(dateIso);
  if (!slate) return [];
  const decisions = await readFrameworkDecisions(dateIso);
  return collectLockedRulesFromFixtures(dateIso, slate.fixtures, decisions);
}

export async function getLockedRulesForSlateDate(options: {
  dateIso: string;
  fixtures: Fixture[];
}): Promise<LockedRulesMonitorResponse> {
  const decisions = await readFrameworkDecisions(options.dateIso);
  const legs = collectLockedRulesFromFixtures(options.dateIso, options.fixtures, decisions);
  const day = summarizeDay(options.dateIso, legs);
  return {
    ruleVersion: LOCKED_RULES_VERSION,
    fromDate: options.dateIso,
    toDate: options.dateIso,
    days: legs.length > 0 ? [day] : [],
    legs,
    totals: day,
  };
}

function summarizeDay(dateIso: string, legs: LockedRuleLeg[]): LockedRulesDaySummary {
  const settledLegs = legs.filter((l) => l.settled);
  const wins = settledLegs.filter((l) => l.won === true).length;
  const losses = settledLegs.filter((l) => l.won === false).length;
  const stake = settledLegs.length;
  const returns = settledLegs.reduce((acc, l) => acc + (l.won ? l.odds : 0), 0);
  const pnl = returns - stake;
  const avgOdds = settledLegs.length > 0 ? settledLegs.reduce((a, l) => a + l.odds, 0) / settledLegs.length : null;
  return {
    dateIso,
    picks: legs.length,
    settled: settledLegs.length,
    wins,
    losses,
    hitRate: settledLegs.length > 0 ? round1((wins / settledLegs.length) * 100) : null,
    avgOdds: avgOdds == null ? null : round2(avgOdds),
    roi: stake > 0 ? round1((pnl / stake) * 100) : null,
    pnl: round2(pnl),
    pending: legs.length - settledLegs.length,
    ruleVersion: LOCKED_RULES_VERSION,
  };
}

function summarizeTotals(legs: LockedRuleLeg[]): LockedRulesDaySummary {
  const base = summarizeDay('all', legs);
  return { ...base, dateIso: 'all' };
}

export async function getLockedRulesMonitor(options: {
  fromDate?: string | null;
  toDate?: string | null;
  includeLegs?: boolean;
} = {}): Promise<LockedRulesMonitorResponse> {
  const fromDate = options.fromDate ?? null;
  const toDate = options.toDate ?? null;
  const dates = (await listArchivedSlateDates()).filter((d) => (!fromDate || d >= fromDate) && (!toDate || d <= toDate));

  const allLegs: LockedRuleLeg[] = [];
  const days: LockedRulesDaySummary[] = [];
  for (const dateIso of dates) {
    const legs = await collectLockedRulesForDate(dateIso);
    if (legs.length === 0) continue;
    allLegs.push(...legs);
    days.push(summarizeDay(dateIso, legs));
  }

  days.sort((a, b) => b.dateIso.localeCompare(a.dateIso));

  return {
    ruleVersion: LOCKED_RULES_VERSION,
    fromDate,
    toDate,
    days,
    legs: options.includeLegs === false ? [] : allLegs.sort((a, b) => b.dateIso.localeCompare(a.dateIso) || a.kickoffTime.localeCompare(b.kickoffTime)),
    totals: summarizeTotals(allLegs),
  };
}
