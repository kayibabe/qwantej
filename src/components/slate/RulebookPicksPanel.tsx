import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { apiFetch } from '../../utils/api.ts';
import { fmtCount, fmtOdds, fmtPercent, fmtSignedPercent } from '../../utils/format.ts';
import { pnlTone } from '../../utils/uiTone.ts';
import { MarketLabelText } from '../ui/MarketLabel.tsx';
import { InlineLoading } from '../ui/States.tsx';
import { useMatchDetail } from '../fixtures/MatchDetailProvider.tsx';
import type { Fixture, MarketType, SettlementStatus } from '../../types/fixtures.ts';
import type { RulebookMatch, RulebookScreenResponse } from '../../types/analytics.ts';

interface LockedRuleLeg {
  dateIso: string;
  fixtureId: string;
  homeTeam: string;
  awayTeam: string;
  competition: string;
  kickoffTime: string;
  marketLabel: string;
  odds: number;
  totalXg: number;
  minXg: number;
  ruleVersion: string;
  settled: boolean;
  won: boolean | null;
  score: string | null;
  fwStatus: string;
  fwEdge: number | null;
}

interface LockedRulesMonitorResponse {
  ruleVersion: string;
  days: { dateIso: string; picks: number; settled: number; wins: number; losses: number; hitRate: number | null; roi: number | null; pnl: number }[];
  legs: LockedRuleLeg[];
  totals: { picks: number; settled: number; wins: number; losses: number; hitRate: number | null; roi: number | null; pnl: number };
}

interface Props {
  dateIso: string;
  fixtures?: Fixture[];
}

const STATUS_STYLES: Record<SettlementStatus, string> = {
  Win: 'bg-emerald-100 text-emerald-800 border-emerald-200',
  'Half Win': 'bg-emerald-100 text-emerald-800 border-emerald-200',
  Lost: 'bg-red-100 text-red-700 border-red-200',
  'Half Loss': 'bg-red-100 text-red-700 border-red-200',
  Void: 'bg-amber-100 text-amber-800 border-amber-200',
  Pending: 'bg-slate-100 text-slate-600 border-slate-200',
  Live: 'bg-sky-100 text-sky-700 border-sky-200',
};

function statusBadge(status: SettlementStatus) {
  return <span className={`rounded border px-1.5 py-0.5 text-[11px] font-semibold uppercase ${STATUS_STYLES[status]}`}>{status}</span>;
}

function isSettledStatus(status: SettlementStatus): boolean {
  return status !== 'Pending' && status !== 'Live';
}

function isWinStatus(status: SettlementStatus): boolean {
  return status === 'Win' || status === 'Half Win';
}

function isLossStatus(status: SettlementStatus): boolean {
  return status === 'Lost' || status === 'Half Loss';
}

interface PickSetStats {
  settled: number;
  wins: number;
  losses: number;
  hit: number | null;
  roi: number | null;
}

interface PickOutcome {
  status: SettlementStatus;
  /** Return for a 1-unit stake once settled; null while pending. */
  returnPerUnit?: number | null;
}

function summarisePicks(picks: PickOutcome[]): PickSetStats {
  const settled = picks.filter((pick) => isSettledStatus(pick.status));
  const wins = picks.filter((pick) => isWinStatus(pick.status)).length;
  const losses = picks.filter((pick) => isLossStatus(pick.status)).length;
  const pnl = settled.reduce(
    (total, pick) => total + ((pick.returnPerUnit ?? 0) - 1),
    0
  );
  return {
    settled: settled.length,
    wins,
    losses,
    hit: settled.length > 0 ? (wins / settled.length) * 100 : null,
    roi: settled.length > 0 ? (pnl / settled.length) * 100 : null,
  };
}

/** Shared record line: count, settled W-L, hit rate and ROI. */
function PickSetSummary({
  badge,
  countLabel,
  stats,
}: {
  badge?: string;
  countLabel: string;
  stats: PickSetStats;
}) {
  return (
    <div className="flex flex-wrap items-center gap-2 text-xs text-slate-600">
      {badge ? (
        <span className="rounded bg-slate-100 px-2 py-0.5 font-semibold text-slate-700">{badge}</span>
      ) : null}
      <span>{countLabel}</span>
      {stats.settled > 0 && (
        <>
          <span>{stats.wins}W-{stats.losses}L</span>
          <span className="font-semibold text-slate-800">Hit {fmtPercent(stats.hit, 1)}</span>
          <span className={`font-semibold ${pnlTone(stats.roi)}`}>ROI {fmtSignedPercent(stats.roi, 1)}</span>
        </>
      )}
    </div>
  );
}

/** Shared match card shell for Fixed rules, Daily stats screen and Merged. */
function PickCard({
  competition,
  homeTeam,
  awayTeam,
  kickoffTime,
  odds,
  onClick,
  children,
}: {
  competition: string;
  homeTeam: string;
  awayTeam: string;
  kickoffTime?: string;
  odds?: number;
  onClick?: () => void;
  children?: ReactNode;
}) {
  const className =
    'rounded-lg border border-emerald-200 bg-emerald-50/40 px-3 py-2.5 text-left hover:border-emerald-300 hover:bg-emerald-50';
  const content = (
    <>
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500 truncate">{competition}</p>
          <p className="mt-0.5 text-sm font-semibold text-slate-900 truncate">{homeTeam} <span className="text-slate-400">vs</span> {awayTeam}</p>
        </div>
        <div className="flex shrink-0 flex-col items-end gap-1">
          {odds != null && (
            <span className="rounded border border-emerald-200 bg-white px-1.5 py-0.5 text-sm font-bold tabular-nums text-emerald-800">{fmtOdds(odds)}</span>
          )}
          {kickoffTime ? (
            <span className="rounded bg-emerald-100 px-1.5 py-0.5 text-[11px] font-semibold tabular-nums text-emerald-800">{kickoffTime}</span>
          ) : null}
        </div>
      </div>
      {children}
    </>
  );
  if (!onClick) return <div className={className}>{content}</div>;
  return (
    <button type="button" onClick={onClick} className={`${className} cursor-pointer`}>
      {content}
    </button>
  );
}

/** Shared pick metadata row: market, hist hit, xG, FT score and status. */
function PickMetaRow({
  marketLabel,
  marketType,
  histHit,
  totalXg,
  score,
  leading,
  status,
  compact = false,
}: {
  marketLabel?: string;
  marketType?: MarketType;
  histHit?: number | null;
  totalXg?: number | null;
  score?: string | null;
  leading?: ReactNode;
  status: SettlementStatus;
  compact?: boolean;
}) {
  return (
    <div
      className={`${
        compact ? 'mt-0.5 text-[11px] text-slate-500' : 'mt-1.5 text-xs text-slate-600'
      } flex flex-wrap items-center gap-x-2 gap-y-1`}
    >
      {leading}
      {marketLabel ? (
        <span className="font-medium text-slate-800">
          <MarketLabelText label={marketLabel} marketType={marketType ?? 'Goals'} />
        </span>
      ) : null}
      {histHit != null ? <span>hist {fmtPercent(histHit, 1)}</span> : null}
      {totalXg != null ? <span>xG {totalXg.toFixed(2)}</span> : null}
      {score ? <span className="font-semibold text-slate-700">FT {score}</span> : null}
      {statusBadge(status)}
    </div>
  );
}

function LockedRulesBlock({ legs, fixtures }: { legs: LockedRuleLeg[]; fixtures: Fixture[] }) {
  const { openFixture } = useMatchDetail();
  const byId = new Map(fixtures.map((f) => [f.id, f]));
  if (legs.length === 0) {
    return <p className="text-sm text-slate-500">No fixed-rule picks for this date (rules: O1.5/U4.5 with xG &amp; league guards, min odds 1.25). Needs archived slate data.</p>;
  }
  const rows = legs.map((leg) => ({
    leg,
    status: (leg.settled ? (leg.won ? 'Win' : 'Lost') : 'Pending') as SettlementStatus,
    returnPerUnit: leg.settled ? (leg.won ? leg.odds : 0) : null,
  }));
  const stats = summarisePicks(rows);

  return (
    <div className="space-y-2">
      <PickSetSummary countLabel={`${fmtCount(legs.length)} picks`} stats={stats} />
      <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
        {rows.map(({ leg, status }) => (
          <PickCard
            key={`${leg.fixtureId}:${leg.marketLabel}`}
            competition={leg.competition}
            homeTeam={leg.homeTeam}
            awayTeam={leg.awayTeam}
            kickoffTime={leg.kickoffTime}
            odds={leg.odds}
            onClick={() => { const fx = byId.get(leg.fixtureId); if (fx) openFixture?.(fx); }}
          >
            <PickMetaRow
              marketLabel={leg.marketLabel}
              marketType="Goals"
              totalXg={leg.totalXg}
              score={leg.score}
              status={status}
            />
          </PickCard>
        ))}
      </div>
    </div>
  );
}

function RulebookBlock({ matches, fixtures }: { matches: RulebookMatch[]; fixtures: Fixture[] }) {
  const { openFixture } = useMatchDetail();
  const byId = new Map(fixtures.map((f) => [f.id, f]));
  if (matches.length === 0) {
    return <p className="text-sm text-slate-500">No stats-screen picks for this date.</p>;
  }
  const picks = matches.flatMap((m) => m.picks);
  const stats = summarisePicks(
    picks.map((p) => ({ status: p.status, returnPerUnit: p.payoutPerUnit }))
  );

  return (
    <div className="space-y-2">
      <PickSetSummary
        countLabel={`${fmtCount(picks.length)} picks / ${fmtCount(matches.length)} matches`}
        stats={stats}
      />
      <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
        {matches.map((match) => {
          const p = match.picks[0];
          if (!p) return null;
          return (
            <PickCard
              key={`${match.fixtureId}:${p.selectionKey}`}
              competition={match.competition}
              homeTeam={match.homeTeam}
              awayTeam={match.awayTeam}
              kickoffTime={match.kickoffTime}
              odds={p.odds}
              onClick={() => { const fx = byId.get(match.fixtureId); if (fx) openFixture?.(fx); }}
            >
              <PickMetaRow
                marketLabel={p.selectionLabel}
                marketType={p.marketType}
                histHit={p.historicalHitRate}
                totalXg={p.context?.totalXg ?? null}
                score={match.score}
                status={p.status}
              />
            </PickCard>
          );
        })}
      </div>
    </div>
  );
}

interface MergedPick {
  key: string;
  fixtureId: string;
  homeTeam: string;
  awayTeam: string;
  competition: string;
  kickoffTime: string;
  matchDate: string;
  score: string | null;
  selectionKey: string;
  selectionLabel: string;
  marketType: MarketType;
  odds: number;
  status: SettlementStatus;
  payoutPerUnit: number | null;
  sources: Array<'Fixed rules' | 'Daily stats screen'>;
  histHit: number | null;
  totalXg: number | null;
}

interface MergedMatch {
  fixtureId: string;
  homeTeam: string;
  awayTeam: string;
  competition: string;
  kickoffTime: string;
  matchDate: string;
  score: string | null;
  picks: MergedPick[];
}

function mergeRulebookPicks(lockedLegs: LockedRuleLeg[], matches: RulebookMatch[]): MergedMatch[] {
  const byFixture = new Map<string, MergedMatch>();

  const ensureMatch = (seed: { fixtureId: string; homeTeam: string; awayTeam: string; competition: string; kickoffTime: string; matchDate: string; score: string | null }) => {
    const existing = byFixture.get(seed.fixtureId);
    if (existing) return existing;
    const created: MergedMatch = { ...seed, picks: [] };
    byFixture.set(seed.fixtureId, created);
    return created;
  };

  for (const leg of lockedLegs) {
    const match = ensureMatch({
      fixtureId: leg.fixtureId,
      homeTeam: leg.homeTeam,
      awayTeam: leg.awayTeam,
      competition: leg.competition,
      kickoffTime: leg.kickoffTime,
      matchDate: leg.dateIso,
      score: leg.score,
    });
    const selectionKey = leg.marketLabel === 'Over 1.5 Goals' ? 'GOALS-O1.5' : leg.marketLabel === 'Under 4.5 Goals' ? 'GOALS-U4.5' : leg.marketLabel;
    const key = `${leg.fixtureId}:${selectionKey}`;
    if (match.picks.some((p) => p.key === key)) continue;
    const status: SettlementStatus = leg.settled ? (leg.won ? 'Win' : 'Lost') : 'Pending';
    match.picks.push({
      key,
      fixtureId: leg.fixtureId,
      homeTeam: leg.homeTeam,
      awayTeam: leg.awayTeam,
      competition: leg.competition,
      kickoffTime: leg.kickoffTime,
      matchDate: leg.dateIso,
      score: leg.score,
      selectionKey,
      selectionLabel: leg.marketLabel,
      marketType: 'Goals',
      odds: leg.odds,
      status,
      payoutPerUnit: leg.settled ? (leg.won ? Math.round(leg.odds * 100) / 100 : 0) : null,
      sources: ['Fixed rules'],
      histHit: null,
      totalXg: leg.totalXg ?? null,
    });
  }

  for (const m of matches) {
    const match = ensureMatch({
      fixtureId: m.fixtureId,
      homeTeam: m.homeTeam,
      awayTeam: m.awayTeam,
      competition: m.competition,
      kickoffTime: m.kickoffTime,
      matchDate: m.matchDate,
      score: m.score,
    });
    for (const p of m.picks) {
      const key = `${m.fixtureId}:${p.selectionKey}`;
      const existing = match.picks.find((x) => x.key === key);
      if (existing) {
        if (!existing.sources.includes('Daily stats screen')) existing.sources.push('Daily stats screen');
        existing.histHit = existing.histHit ?? p.historicalHitRate;
        existing.totalXg = existing.totalXg ?? p.context?.totalXg ?? null;
        if (existing.status === 'Pending') existing.status = p.status;
        if (existing.payoutPerUnit == null) existing.payoutPerUnit = p.payoutPerUnit;
        continue;
      }
      match.picks.push({
        key,
        fixtureId: m.fixtureId,
        homeTeam: m.homeTeam,
        awayTeam: m.awayTeam,
        competition: m.competition,
        kickoffTime: m.kickoffTime,
        matchDate: m.matchDate,
        score: m.score,
        selectionKey: p.selectionKey,
        selectionLabel: p.selectionLabel,
        marketType: p.marketType,
        odds: p.odds,
        status: p.status,
        payoutPerUnit: p.payoutPerUnit,
        sources: ['Daily stats screen'],
        histHit: p.historicalHitRate,
        totalXg: p.context?.totalXg ?? null,
      });
    }
  }

  return [...byFixture.values()]
    .filter((m) => m.picks.length > 0)
    .sort((a, b) => a.kickoffTime.localeCompare(b.kickoffTime) || a.homeTeam.localeCompare(b.homeTeam));
}

function MergedBlock({ matches, fixtures }: { matches: MergedMatch[]; fixtures: Fixture[] }) {
  const { openFixture } = useMatchDetail();
  const byId = new Map(fixtures.map((f) => [f.id, f]));
  const picks = matches.flatMap((m) => m.picks);
  if (picks.length === 0) {
    return <p className="text-sm text-slate-500">No merged picks for this date.</p>;
  }
  const stats = summarisePicks(
    picks.map((p) => ({ status: p.status, returnPerUnit: p.payoutPerUnit }))
  );

  return (
    <div className="space-y-2">
      <PickSetSummary
        badge="Merged"
        countLabel={`${fmtCount(picks.length)} unique picks / ${fmtCount(matches.length)} matches`}
        stats={stats}
      />
      <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
        {matches.map((match) => (
          <PickCard
            key={match.fixtureId}
            competition={match.competition}
            homeTeam={match.homeTeam}
            awayTeam={match.awayTeam}
            kickoffTime={match.kickoffTime}
            onClick={() => { const fx = byId.get(match.fixtureId); if (fx) openFixture?.(fx); }}
          >
            {match.score ? (
              <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-500">
                <span className="font-semibold text-slate-700">FT {match.score}</span>
              </div>
            ) : null}
            <div className="mt-2 space-y-1.5">
              {match.picks.map((p) => (
                <div key={p.key} className="rounded-md border border-white/80 bg-white/80 px-2 py-1.5">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="text-xs font-semibold text-slate-800 truncate">
                        <MarketLabelText label={p.selectionLabel} marketType={p.marketType} />
                      </p>
                      <PickMetaRow
                        compact
                        leading={<span>{p.sources.join(' + ')}</span>}
                        histHit={p.histHit}
                        totalXg={p.totalXg}
                        status={p.status}
                      />
                    </div>
                    <span className="shrink-0 rounded border border-emerald-200 bg-white px-1.5 py-0.5 text-xs font-bold tabular-nums text-emerald-800">{fmtOdds(p.odds)}</span>
                  </div>
                </div>
              ))}
            </div>
          </PickCard>
        ))}
      </div>
    </div>
  );
}

type RulebookTab = 'locked' | 'rulebook' | 'merged';

export function RulebookPicksPanel({ dateIso, fixtures = [] }: Props) {
  const [tab, setTab] = useState<RulebookTab>('rulebook');
  const [loading, setLoading] = useState(false);
  const [rulebook, setRulebook] = useState<RulebookScreenResponse | null>(null);
  const [locked, setLocked] = useState<LockedRulesMonitorResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [marketFilter, setMarketFilter] = useState<string>('all');

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    Promise.all([
      apiFetch<RulebookScreenResponse>('/api/analytics/rulebook', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ dateIso, live: true }),
      }),
      apiFetch<LockedRulesMonitorResponse>('/api/analytics/locked-rules', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ dateIso, from: dateIso, to: dateIso, includeLegs: true, live: true }),
      }),
    ])
      .then(([rb, lr]) => {
        if (cancelled) return;
        setRulebook(rb && Array.isArray(rb.matches) ? rb : null);
        setLocked(lr && Array.isArray(lr.legs) ? lr : null);
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : 'Could not load rule-based picks.');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => { cancelled = true; };
  }, [dateIso]);

  const lockedLegsRaw = (locked?.legs ?? []).filter((l) => l.dateIso === dateIso);
  const rulebookMatchesRaw = rulebook?.matches ?? [];

  const marketOptions = Array.from(new Set([
    ...lockedLegsRaw.map((l) => l.marketLabel),
    ...rulebookMatchesRaw.flatMap((m) => m.picks.map((p) => p.selectionLabel)),
  ])).sort((a, b) => a.localeCompare(b));

  const marketFilterActive = marketFilter !== 'all' && marketOptions.includes(marketFilter);
  const activeMarket = marketFilterActive ? marketFilter : 'all';

  const lockedLegs = activeMarket === 'all' ? lockedLegsRaw : lockedLegsRaw.filter((l) => l.marketLabel === activeMarket);
  const rulebookMatches = activeMarket === 'all'
    ? rulebookMatchesRaw
    : rulebookMatchesRaw
        .map((m) => ({ ...m, picks: m.picks.filter((p) => p.selectionLabel === activeMarket) }))
        .filter((m) => m.picks.length > 0);

  const mergedMatches = mergeRulebookPicks(lockedLegs, rulebookMatches);
  const mergedPickCount = mergedMatches.reduce((n, m) => n + m.picks.length, 0);
  const total = mergedPickCount;

  return (
    <section aria-label="Rule-based picks" className="rounded-xl border border-slate-200 bg-white px-4 py-4 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-sm font-semibold text-slate-900">Rule-based picks for this slate</p>
          <p className="text-xs text-slate-500">Two checks: fixed safety rules and a daily stats screen (one pick per match).</p>
        </div>
        {!loading && <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs font-semibold text-slate-700">{fmtCount(total)} picks</span>}
      </div>

      {loading && <InlineLoading label="Loading picks..." />}
      {error && <p className="text-sm text-red-700">{error}</p>}
      {!loading && !error && (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-semibold uppercase tracking-wide text-slate-500">Market</span>
            <button
              type="button"
              onClick={() => setMarketFilter('all')}
              className={`rounded-full px-2.5 py-1 text-xs font-semibold border cursor-pointer transition-colors ${activeMarket === 'all' ? 'bg-slate-800 text-white border-slate-800' : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'}`}
            >
              All
            </button>
            {marketOptions.map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => setMarketFilter(m)}
                className={`rounded-full px-2.5 py-1 text-xs font-semibold border cursor-pointer transition-colors ${activeMarket === m ? 'bg-slate-800 text-white border-slate-800' : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'}`}
              >
                {m}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap gap-2" role="tablist" aria-label="Pick sets">
            <button
              id="pick-set-tab-rulebook"
              type="button"
              role="tab"
              aria-selected={tab === 'rulebook'}
              aria-controls="pick-set-panel"
              onClick={() => setTab('rulebook')}
              className={`rounded-lg px-3 py-1.5 text-sm font-semibold border cursor-pointer transition-colors ${tab === 'rulebook' ? 'bg-emerald-700 text-white border-emerald-700' : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'}`}
            >
              Daily stats screen <span className={`ml-1 text-xs ${tab === 'rulebook' ? 'text-emerald-100' : 'text-slate-500'}`}>({fmtCount(rulebookMatches.length)})</span>
            </button>
            <button
              id="pick-set-tab-locked"
              type="button"
              role="tab"
              aria-selected={tab === 'locked'}
              aria-controls="pick-set-panel"
              onClick={() => setTab('locked')}
              className={`rounded-lg px-3 py-1.5 text-sm font-semibold border cursor-pointer transition-colors ${tab === 'locked' ? 'bg-emerald-700 text-white border-emerald-700' : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'}`}
            >
              Fixed rules <span className={`ml-1 text-xs ${tab === 'locked' ? 'text-emerald-100' : 'text-slate-500'}`}>({fmtCount(lockedLegs.length)})</span>
            </button>
            <button
              id="pick-set-tab-merged"
              type="button"
              role="tab"
              aria-selected={tab === 'merged'}
              aria-controls="pick-set-panel"
              onClick={() => setTab('merged')}
              className={`rounded-lg px-3 py-1.5 text-sm font-semibold border cursor-pointer transition-colors ${tab === 'merged' ? 'bg-emerald-700 text-white border-emerald-700' : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'}`}
            >
              Merged (Fixed rules &amp; Daily stats screen) <span className={`ml-1 text-xs ${tab === 'merged' ? 'text-emerald-100' : 'text-slate-500'}`}>({fmtCount(mergedPickCount)})</span>
            </button>
          </div>

          <div
            id="pick-set-panel"
            role="tabpanel"
            aria-labelledby={`pick-set-tab-${tab}`}
            tabIndex={0}
          >
            {tab === 'locked' ? (
              <LockedRulesBlock legs={lockedLegs} fixtures={fixtures} />
            ) : tab === 'rulebook' ? (
              <RulebookBlock matches={rulebookMatches} fixtures={fixtures} />
            ) : (
              <MergedBlock matches={mergedMatches} fixtures={fixtures} />
            )}
          </div>

          <p className="text-[11px] text-slate-500">
            {tab === 'locked'
              ? 'Fixed rules (O1.5/U4.5, xG + league guards, min odds 1.25). Based on past hit rates and match context — not a guaranteed outcome.'
              : tab === 'rulebook'
                ? 'Daily stats screen: qualified from past results (the reviewed day is excluded), one pick per match, with context/xG guards. Based on hit rates — not a guaranteed outcome.'
                : 'Merged view: unique picks only (deduped by match + market). One match may show multiple different markets; same market is never listed twice. Source shows which check(s) flagged it.'}
          </p>
        </>
      )}
    </section>
  );
}
