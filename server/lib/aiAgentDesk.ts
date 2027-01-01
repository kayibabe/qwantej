import type { AccaLeg, Fixture } from '../../src/types/fixtures.ts';
import type { MatchVerdict } from '../../src/types/matchVerdict.ts';
import { buildMatchDetailPackage } from './matchDetail.ts';
import { readArchivedSlate, listArchivedSlateDates } from './slateArchive.ts';
import { hydrateFromDecisionLog } from './decisionReplay.ts';
import { readDecisionFile } from './frameworkDecisionLog.ts';
import { getOddsMovement } from './oddsSnapshots.ts';
import { ticketEconomics } from '../../src/utils/ticketGuard.ts';
import { computeMatchVerdictPerformance } from './matchVerdictPerformance.ts';
import { computeAiPerformance } from './aiPerformance.ts';

export interface AgentFinding {
  code: string;
  severity: 'info' | 'warn' | 'action';
  title: string;
  detail: string;
  fixtureId?: string;
  marketId?: string;
}

export interface TriageItem {
  fixtureId: string;
  match: string;
  kickoffTime: string;
  action: MatchVerdict['action'];
  score: number;
  topPick: string | null;
  reason: string;
}

export interface AiAgentReport {
  generatedAt: string;
  dateIso: string;
  triage: { items: TriageItem[]; summary: string };
  oddsWatcher: { findings: AgentFinding[]; summary: string };
  portfolioRisk: { findings: AgentFinding[]; summary: string; economics: ReturnType<typeof ticketEconomics> | null };
  postMatchReview: { findings: AgentFinding[]; summary: string };
  dataQuality: { findings: AgentFinding[]; summary: string };
  experiments: { findings: AgentFinding[]; summary: string };
}

function round(value: number, digits = 2): number {
  const f = 10 ** digits;
  return Math.round(value * f) / f;
}

async function loadDateFixtures(dateIso: string): Promise<Fixture[]> {
  const archived = await readArchivedSlate(dateIso);
  const fixtures = archived?.fixtures ?? [];
  if (fixtures.length === 0) return [];
  const decisionFile = await readDecisionFile(dateIso);
  return hydrateFromDecisionLog(fixtures, dateIso, Date.now(), { includeScheduled: true })
    .catch(() => fixtures);
}

export async function buildTriageAgent(dateIso: string): Promise<AiAgentReport['triage']> {
  const fixtures = await loadDateFixtures(dateIso);
  const items = fixtures
    .filter((f) => f.status === 'Scheduled')
    .map((fixture) => {
      const pkg = buildMatchDetailPackage(fixture, { decisionSource: fixture.framework ? 'live' : 'none' });
      const v = pkg.verdict;
      const reason = v.risks[0]?.text ?? v.reasons[0]?.text ?? v.summary;
      return {
        fixtureId: fixture.id,
        match: `${fixture.homeTeam} v ${fixture.awayTeam}`,
        kickoffTime: fixture.kickoffTime,
        action: v.action,
        score: v.score,
        topPick: v.topPick ? `${v.topPick.label} @ ${v.topPick.odds.toFixed(2)}` : null,
        reason,
      } satisfies TriageItem;
    })
    .sort((a, b) => {
      const rank = { act: 0, watch: 1, pass: 2 } as const;
      return rank[a.action] - rank[b.action] || b.score - a.score || a.match.localeCompare(b.match);
    });

  const counts = { act: items.filter((i) => i.action === 'act').length, watch: items.filter((i) => i.action === 'watch').length, pass: items.filter((i) => i.action === 'pass').length };
  return {
    items: items.slice(0, 30),
    summary: `${items.length} scheduled matches triaged: ${counts.act} act, ${counts.watch} watch, ${counts.pass} pass.`,
  };
}

export async function buildOddsWatcherAgent(dateIso: string): Promise<AiAgentReport['oddsWatcher']> {
  const fixtures = await loadDateFixtures(dateIso);
  const findings: AgentFinding[] = [];
  for (const fixture of fixtures) {
    const markets = (fixture.allMarkets ?? fixture.markets).slice(0, 12);
    for (const market of markets) {
      let points: ReturnType<typeof getOddsMovement> = [];
      try {
        points = getOddsMovement(fixture.id, market.id, 10);
      } catch {
        continue;
      }
      if (points.length < 2) continue;
      const first = points[0].odds;
      const last = points[points.length - 1].odds;
      if (!(first > 1) || !(last > 1)) continue;
      const deltaPct = ((last - first) / first) * 100;
      if (Math.abs(deltaPct) < 5) continue;
      const direction = deltaPct < 0 ? 'shortened' : 'drifted';
      findings.push({
        code: 'ODDS_MOVE',
        severity: Math.abs(deltaPct) >= 10 ? 'action' : 'warn',
        title: `${fixture.homeTeam} v ${fixture.awayTeam} ${market.label} ${direction}`,
        detail: `${market.label} moved ${round(deltaPct, 1)}% (${first.toFixed(2)} -> ${last.toFixed(2)}) across ${points.length} snapshots.`,
        fixtureId: fixture.id,
        marketId: market.id,
      });
    }
  }
  findings.sort((a, b) => (a.severity === b.severity ? 0 : a.severity === 'action' ? -1 : 1));
  return {
    findings: findings.slice(0, 25),
    summary: findings.length === 0 ? 'No significant odds moves (>=5%) detected from stored snapshots.' : `${findings.length} significant odds moves detected.`,
  };
}

export function buildPortfolioRiskAgent(legs: AccaLeg[]): AiAgentReport['portfolioRisk'] {
  const findings: AgentFinding[] = [];
  if (legs.length === 0) {
    return { findings: [], summary: 'No legs provided for portfolio risk check.', economics: null };
  }
  const economics = ticketEconomics(legs);
  if (legs.length > 5) findings.push({ code: 'LEG_COUNT', severity: 'warn', title: 'High leg count', detail: `${legs.length} legs increases variance and product overround.` });
  const byFixture = new Map<string, number>();
  const byLeague = new Map<string, number>();
  for (const leg of legs) {
    byFixture.set(leg.fixtureId, (byFixture.get(leg.fixtureId) ?? 0) + 1);
    byLeague.set(leg.competition, (byLeague.get(leg.competition) ?? 0) + 1);
  }
  for (const [fixtureId, count] of byFixture) {
    if (count > 1) findings.push({ code: 'SAME_FIXTURE', severity: 'action', title: 'Duplicate fixture exposure', detail: `Fixture ${fixtureId} appears ${count} times.`, fixtureId });
  }
  for (const [league, count] of byLeague) {
    if (count > 2) findings.push({ code: 'LEAGUE_CONCENTRATION', severity: 'warn', title: 'League concentration', detail: `${league} has ${count} legs.` });
  }
  if ((economics.expectedValue ?? 0) <= 0) findings.push({ code: 'NEGATIVE_EV', severity: 'action', title: 'Non-positive ticket EV', detail: `Model EV is ${round((economics.expectedValue ?? 0) * 100, 2)}%.` });
  if ((economics.modelChance ?? 0) < 0.2) findings.push({ code: 'LOW_JOINT_PROB', severity: 'warn', title: 'Low joint hit probability', detail: `Joint model chance is ${round((economics.modelChance ?? 0) * 100, 2)}%.` });
  return {
    findings,
    summary: findings.length === 0 ? 'No major portfolio risk flags.' : `${findings.length} portfolio risk finding(s).`,
    economics,
  };
}

export async function buildPostMatchReviewAgent(): Promise<AiAgentReport['postMatchReview']> {
  const perf = await computeMatchVerdictPerformance();
  const findings: AgentFinding[] = [];
  const act = perf.rows.find((r) => r.key === 'act');
  if (act && act.settled >= 20 && (act.roiPct ?? 0) < 0) {
    findings.push({ code: 'ACT_NEGATIVE_ROI', severity: 'warn', title: 'Act verdicts under water', detail: `Act ROI is ${act.roiPct}% over ${act.settled} settled picks.` });
  }
  if (act && act.settled < 20) {
    findings.push({ code: 'SMALL_SAMPLE', severity: 'info', title: 'Small sample', detail: `Only ${act.settled} settled Act picks; do not tune weights yet.` });
  }
  for (const flagRow of perf.byFlag.filter((r) => r.settled >= 20 && (r.avgClvPct ?? 0) < 0)) {
    findings.push({ code: 'FLAG_NEGATIVE_CLV', severity: 'warn', title: `Flag ${flagRow.label} has negative CLV`, detail: `${flagRow.label}: ${flagRow.settled} settled, avg CLV ${flagRow.avgClvPct}%` });
  }
  return {
    findings,
    summary: `Settled verdicts: ${perf.settled} across ${perf.dates} dates. ${act ? `Act hit rate ${act.hitRate ?? 'n/a'}%, ROI ${act.roiPct ?? 'n/a'}%, Brier ${act.brierModel ?? 'n/a'}, CLV ${act.avgClvPct ?? 'n/a'}%.` : 'No Act data yet.'}`,
  };
}

export async function buildDataQualityAgent(dateIso: string): Promise<AiAgentReport['dataQuality']> {
  const fixtures = await loadDateFixtures(dateIso);
  const findings: AgentFinding[] = [];
  for (const fixture of fixtures) {
    if (!fixture.pricedAt) findings.push({ code: 'MISSING_PRICED_AT', severity: 'warn', title: 'Missing pricedAt', detail: `${fixture.homeTeam} v ${fixture.awayTeam} has no price timestamp.`, fixtureId: fixture.id });
    if ((fixture.allMarkets ?? fixture.markets).length === 0) findings.push({ code: 'NO_MARKETS', severity: 'action', title: 'No markets', detail: `${fixture.homeTeam} v ${fixture.awayTeam} has no priced markets.`, fixtureId: fixture.id });
    if (fixture.status === 'Finished' && (fixture.score?.home == null || fixture.score?.away == null)) findings.push({ code: 'FINISHED_NO_SCORE', severity: 'action', title: 'Finished without score', detail: `${fixture.homeTeam} v ${fixture.awayTeam} finished but score missing.`, fixtureId: fixture.id });
  }
  const dates = await listArchivedSlateDates();
  if (dates.length === 0) findings.push({ code: 'NO_ARCHIVES', severity: 'warn', title: 'No slate archives', detail: 'No archived slates found on disk.' });
  return {
    findings: findings.slice(0, 40),
    summary: findings.length === 0 ? `Data quality checks passed for ${fixtures.length} fixtures.` : `${findings.length} data-quality finding(s) for ${dateIso}.`,
  };
}

export async function buildExperimentAgent(): Promise<AiAgentReport['experiments']> {
  const [verdictPerf, aiPerf] = await Promise.all([computeMatchVerdictPerformance(), computeAiPerformance()]);
  const findings: AgentFinding[] = [];
  const act = verdictPerf.rows.find((r) => r.key === 'act');
  const enough = (act?.settled ?? 0) >= 200;
  const clvOk = (act?.avgClvPct ?? -Infinity) > 0;
  findings.push({
    code: enough ? 'WEIGHTS_READY_FOR_REVIEW' : 'WEIGHTS_LOCKED',
    severity: enough ? 'info' : 'warn',
    title: enough ? 'Verdict weights eligible for review' : 'Verdict weights locked to defaults',
    detail: enough
      ? `Act sample ${act?.settled}. CLV ${act?.avgClvPct ?? 'n/a'}%, Brier ${act?.brierModel ?? 'n/a'}. Only change weights with out-of-sample evidence.`
      : `Only ${act?.settled ?? 0}/200 settled Act picks. Keep default weights.`,
  });
  if (enough && !clvOk) findings.push({ code: 'CLV_NOT_POSITIVE', severity: 'warn', title: 'CLV gate not passed', detail: `Act avg CLV is ${act?.avgClvPct ?? 'n/a'}%; do not promote weight changes.` });
  findings.push({
    code: 'AI_DESK_SAMPLE',
    severity: 'info',
    title: 'AI desk evidence',
    detail: `AI desk settled picks: ${aiPerf.sample.settled}, ROI rows available: ${aiPerf.rows.length}. Use as baseline before tuning.`,
  });
  return {
    findings,
    summary: `Verdict settled ${verdictPerf.settled}; AI desk settled ${aiPerf.sample.settled}. Evidence-gated tuning only.`,
  };
}

export async function buildAiAgentReport(dateIso: string, legs: AccaLeg[] = []): Promise<AiAgentReport> {
  const [triage, oddsWatcher, postMatchReview, dataQuality, experiments] = await Promise.all([
    buildTriageAgent(dateIso),
    buildOddsWatcherAgent(dateIso),
    buildPostMatchReviewAgent(),
    buildDataQualityAgent(dateIso),
    buildExperimentAgent(),
  ]);
  const portfolioRisk = buildPortfolioRiskAgent(legs);
  return {
    generatedAt: new Date().toISOString(),
    dateIso,
    triage,
    oddsWatcher,
    portfolioRisk,
    postMatchReview,
    dataQuality,
    experiments,
  };
}
