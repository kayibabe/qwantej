import { useEffect, useState } from 'react';
import { apiFetch } from '../../utils/api.ts';
import { fmtCount, fmtOdds, fmtPercent, fmtSignedPercent } from '../../utils/format.ts';
import { pnlTone } from '../../utils/uiTone.ts';
import { MarketLabelText } from '../ui/MarketLabel.tsx';
import { InlineLoading } from '../ui/States.tsx';
import { useMatchDetail } from '../fixtures/MatchDetailProvider.tsx';
import type { Fixture, SettlementStatus } from '../../types/fixtures.ts';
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

function LockedRulesBlock({ legs, version, fixtures }: { legs: LockedRuleLeg[]; version: string; fixtures: Fixture[] }) {
  const { openFixture } = useMatchDetail();
  const byId = new Map(fixtures.map((f) => [f.id, f]));
  if (legs.length === 0) {
    return <p className="text-sm text-slate-500">No locked-rule picks for this date (rules: O1.5/U4.5 with xG &amp; league guards, min odds 1.25). Needs archived slate data.</p>;
  }
  const settled = legs.filter((l) => l.settled);
  const wins = settled.filter((l) => l.won === true).length;
  const losses = settled.filter((l) => l.won === false).length;
  const pnl = settled.reduce((a, l) => a + (l.won ? l.odds - 1 : -1), 0);
  const roi = settled.length > 0 ? (pnl / settled.length) * 100 : null;
  const hit = settled.length > 0 ? (wins / settled.length) * 100 : null;

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2 text-xs text-slate-600">
        <span className="rounded bg-slate-100 px-2 py-0.5 font-semibold text-slate-700">{version}</span>
        <span>{fmtCount(legs.length)} picks</span>
        {settled.length > 0 && (
          <>
            <span>{wins}W-{losses}L</span>
            <span className="font-semibold text-slate-800">Hit {fmtPercent(hit, 1)}</span>
            <span className={`font-semibold ${pnlTone(roi)}`}>ROI {fmtSignedPercent(roi, 1)}</span>
          </>
        )}
      </div>
      <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
        {legs.map((leg) => {
          const status: SettlementStatus = leg.settled ? (leg.won ? 'Win' : 'Lost') : 'Pending';
          return (
            <button
              key={`${leg.fixtureId}:${leg.marketLabel}`}
              type="button"
              onClick={() => { const fx = byId.get(leg.fixtureId); if (fx) openFixture?.(fx); }}
              className="rounded-lg border border-emerald-200 bg-emerald-50/40 px-3 py-2.5 text-left hover:border-emerald-300 hover:bg-emerald-50 cursor-pointer"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500 truncate">{leg.competition}</p>
                  <p className="mt-0.5 text-sm font-semibold text-slate-900 truncate">{leg.homeTeam} <span className="text-slate-400">vs</span> {leg.awayTeam}</p>
                </div>
                <span className="shrink-0 rounded border border-emerald-200 bg-white px-1.5 py-0.5 text-sm font-bold tabular-nums text-emerald-800">{fmtOdds(leg.odds)}</span>
              </div>
              <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-600">
                <span className="font-medium text-slate-800">{leg.marketLabel}</span>
                <span>xG {leg.totalXg.toFixed(2)}</span>
                {leg.score ? <span className="font-semibold text-slate-700">FT {leg.score}</span> : null}
                {statusBadge(status)}
              </div>
            </button>
          );
        })}
      </div>
    </div>
  );
}

function RulebookBlock({ matches, fixtures }: { matches: RulebookMatch[]; fixtures: Fixture[] }) {
  const { openFixture } = useMatchDetail();
  const byId = new Map(fixtures.map((f) => [f.id, f]));
  if (matches.length === 0) {
    return <p className="text-sm text-slate-500">No rulebook-qualified picks for this date.</p>;
  }
  const picks = matches.flatMap((m) => m.picks);
  const settled = picks.filter((p) => p.status === 'Win' || p.status === 'Lost' || p.status === 'Half Win' || p.status === 'Half Loss' || p.status === 'Void');
  const wins = picks.filter((p) => p.status === 'Win' || p.status === 'Half Win').length;
  const losses = picks.filter((p) => p.status === 'Lost' || p.status === 'Half Loss').length;
  const pnl = settled.reduce((a, p) => a + ((p.payoutPerUnit ?? 0) - 1), 0);
  const roi = settled.length > 0 ? (pnl / settled.length) * 100 : null;
  const hit = settled.length > 0 ? (wins / settled.length) * 100 : null;

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2 text-xs text-slate-600">
        <span className="rounded bg-slate-100 px-2 py-0.5 font-semibold text-slate-700">rb-2026-12-31-v2</span>
        <span>{fmtCount(picks.length)} picks / {fmtCount(matches.length)} matches</span>
        {settled.length > 0 && (
          <>
            <span>{wins}W-{losses}L</span>
            <span className="font-semibold text-slate-800">Hit {fmtPercent(hit, 1)}</span>
            <span className={`font-semibold ${pnlTone(roi)}`}>ROI {fmtSignedPercent(roi, 1)}</span>
          </>
        )}
      </div>
      <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
        {matches.map((match) => {
          const p = match.picks[0];
          if (!p) return null;
          return (
            <button
              key={`${match.fixtureId}:${p.selectionKey}`}
              type="button"
              onClick={() => { const fx = byId.get(match.fixtureId); if (fx) openFixture?.(fx); }}
              className="rounded-lg border border-emerald-200 bg-emerald-50/40 px-3 py-2.5 text-left hover:border-emerald-300 hover:bg-emerald-50 cursor-pointer"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500 truncate">{match.competition}</p>
                  <p className="mt-0.5 text-sm font-semibold text-slate-900 truncate">{match.homeTeam} <span className="text-slate-400">vs</span> {match.awayTeam}</p>
                </div>
                <span className="shrink-0 rounded border border-emerald-200 bg-white px-1.5 py-0.5 text-sm font-bold tabular-nums text-emerald-800">{fmtOdds(p.odds)}</span>
              </div>
              <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-600">
                <span className="font-medium text-slate-800"><MarketLabelText label={p.selectionLabel} marketType={p.marketType} /></span>
                <span>hist {fmtPercent(p.historicalHitRate, 1)}</span>
                <span className={pnlTone(p.historicalRoi)}>ROI {fmtSignedPercent(p.historicalRoi, 1)}</span>
                {match.score ? <span className="font-semibold text-slate-700">FT {match.score}</span> : null}
                {statusBadge(p.status)}
              </div>
            </button>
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
  marketType: string;
  odds: number;
  status: SettlementStatus;
  payoutPerUnit: number | null;
  sources: Array<'Locked v1' | 'Rulebook v2'>;
  histHit: number | null;
  histRoi: number | null;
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
      sources: ['Locked v1'],
      histHit: null,
      histRoi: null,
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
        if (!existing.sources.includes('Rulebook v2')) existing.sources.push('Rulebook v2');
        existing.histHit = existing.histHit ?? p.historicalHitRate;
        existing.histRoi = existing.histRoi ?? p.historicalRoi;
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
        sources: ['Rulebook v2'],
        histHit: p.historicalHitRate,
        histRoi: p.historicalRoi,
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
  const settled = picks.filter((p) => p.status === 'Win' || p.status === 'Lost' || p.status === 'Half Win' || p.status === 'Half Loss' || p.status === 'Void');
  const wins = picks.filter((p) => p.status === 'Win' || p.status === 'Half Win').length;
  const losses = picks.filter((p) => p.status === 'Lost' || p.status === 'Half Loss').length;
  const pnl = settled.reduce((a, p) => a + ((p.payoutPerUnit ?? 0) - 1), 0);
  const roi = settled.length > 0 ? (pnl / settled.length) * 100 : null;
  const hit = settled.length > 0 ? (wins / settled.length) * 100 : null;

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2 text-xs text-slate-600">
        <span className="rounded bg-slate-100 px-2 py-0.5 font-semibold text-slate-700">Merged</span>
        <span>{fmtCount(picks.length)} unique picks / {fmtCount(matches.length)} matches</span>
        {settled.length > 0 && (
          <>
            <span>{wins}W-{losses}L</span>
            <span className="font-semibold text-slate-800">Hit {fmtPercent(hit, 1)}</span>
            <span className={`font-semibold ${pnlTone(roi)}`}>ROI {fmtSignedPercent(roi, 1)}</span>
          </>
        )}
      </div>
      <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
        {matches.map((match) => (
          <button
            key={match.fixtureId}
            type="button"
            onClick={() => { const fx = byId.get(match.fixtureId); if (fx) openFixture?.(fx); }}
            className="rounded-lg border border-emerald-200 bg-emerald-50/40 px-3 py-2.5 text-left hover:border-emerald-300 hover:bg-emerald-50 cursor-pointer"
          >
            <div className="min-w-0">
              <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500 truncate">{match.competition}</p>
              <p className="mt-0.5 text-sm font-semibold text-slate-900 truncate">{match.homeTeam} <span className="text-slate-400">vs</span> {match.awayTeam}</p>
              <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-500">
                <span>{match.kickoffTime}</span>
                {match.score ? <span className="font-semibold text-slate-700">FT {match.score}</span> : null}
              </div>
            </div>
            <div className="mt-2 space-y-1.5">
              {match.picks.map((p) => (
                <div key={p.key} className="rounded-md border border-white/80 bg-white/80 px-2 py-1.5">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="text-xs font-semibold text-slate-800 truncate">{p.selectionLabel}</p>
                      <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-slate-500">
                        <span>{p.sources.join(' + ')}</span>
                        {p.histHit != null ? <span>hist {fmtPercent(p.histHit, 1)}</span> : null}
                        {p.histRoi != null ? <span className={pnlTone(p.histRoi)}>ROI {fmtSignedPercent(p.histRoi, 1)}</span> : null}
                        {statusBadge(p.status)}
                      </div>
                    </div>
                    <span className="shrink-0 rounded border border-emerald-200 bg-white px-1.5 py-0.5 text-xs font-bold tabular-nums text-emerald-800">{fmtOdds(p.odds)}</span>
                  </div>
                </div>
              ))}
            </div>
          </button>
        ))}
      </div>
    </div>
  );
}

type RulebookTab = 'locked' | 'rulebook' | 'merged';

export function RulebookPicksPanel({ dateIso, fixtures = [] }: Props) {
  const [tab, setTab] = useState<RulebookTab>('locked');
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
        if (!cancelled) setError(err instanceof Error ? err.message : 'Could not load rulebook picks.');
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
    <section aria-label="Rulebook picks" className="rounded-xl border border-slate-200 bg-white px-4 py-4 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-sm font-semibold text-slate-900">Rulebook picks for this slate</p>
          <p className="text-xs text-slate-500">Locked rules v1 (fixed, context-guarded) + Rulebook v2 day screen (qualified, one-per-match).</p>
        </div>
        {!loading && <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs font-semibold text-slate-700">{fmtCount(total)} picks</span>}
      </div>

      {loading && <InlineLoading label="Loading rulebook picks..." />}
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

          <div className="flex flex-wrap gap-2" role="tablist" aria-label="Rulebook pick sets">
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'locked'}
              onClick={() => setTab('locked')}
              className={`rounded-lg px-3 py-1.5 text-sm font-semibold border cursor-pointer transition-colors ${tab === 'locked' ? 'bg-emerald-700 text-white border-emerald-700' : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'}`}
            >
              Locked rules v1 <span className={`ml-1 text-xs ${tab === 'locked' ? 'text-emerald-100' : 'text-slate-500'}`}>({fmtCount(lockedLegs.length)})</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'rulebook'}
              onClick={() => setTab('rulebook')}
              className={`rounded-lg px-3 py-1.5 text-sm font-semibold border cursor-pointer transition-colors ${tab === 'rulebook' ? 'bg-emerald-700 text-white border-emerald-700' : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'}`}
            >
              Rulebook v2 (day screen) <span className={`ml-1 text-xs ${tab === 'rulebook' ? 'text-emerald-100' : 'text-slate-500'}`}>({fmtCount(rulebookMatches.length)})</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'merged'}
              onClick={() => setTab('merged')}
              className={`rounded-lg px-3 py-1.5 text-sm font-semibold border cursor-pointer transition-colors ${tab === 'merged' ? 'bg-emerald-700 text-white border-emerald-700' : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'}`}
            >
              Merged <span className={`ml-1 text-xs ${tab === 'merged' ? 'text-emerald-100' : 'text-slate-500'}`}>({fmtCount(mergedPickCount)})</span>
            </button>
          </div>

          <div role="tabpanel">
            {tab === 'locked' ? (
              <LockedRulesBlock legs={lockedLegs} version={locked?.ruleVersion ?? 'v1-2026-12-31'} fixtures={fixtures} />
            ) : tab === 'rulebook' ? (
              <RulebookBlock matches={rulebookMatches} fixtures={fixtures} />
            ) : (
              <MergedBlock matches={mergedMatches} fixtures={fixtures} />
            )}
          </div>

          <p className="text-[11px] text-slate-500">
            {tab === 'locked'
              ? 'Fixed contract (O1.5/U4.5, xG + league guards, min odds 1.25). Frequency/context signal, not guaranteed edge.'
              : tab === 'rulebook'
                ? 'Rulebook v2 excludes the reviewed day from historical qualification; one leg per match; context/xG guards applied. Frequency/context signal, not guaranteed edge.'
                : 'Merged view: unique picks only (deduped by match + market). One match may show multiple different markets; same market is never listed twice. Source shows which system(s) flagged it.'}
          </p>
        </>
      )}
    </section>
  );
}
