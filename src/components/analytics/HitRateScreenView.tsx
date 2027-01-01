import { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, CalendarDays, ChevronDown, Radio } from 'lucide-react';
import type { HitRateScreenMarket, HitRateScreenMatch, HitRateScreenResponse } from '../../types/analytics.ts';
import type { SettlementStatus } from '../../types/fixtures.ts';
import { apiFetch } from '../../utils/api.ts';
import { fmtCount, fmtOdds, fmtPercent, fmtSignedPercent } from '../../utils/format.ts';
import { pnlTone } from '../../utils/uiTone.ts';
import { DataCard } from '../ui/DataCard.tsx';
import { MarketLabelText } from '../ui/MarketLabel.tsx';
import { EmptyState, ErrorState, InlineLoading, LoadingState } from '../ui/States.tsx';
import { useMatchDetail } from '../fixtures/MatchDetailProvider.tsx';

interface HitRateScreenViewProps {
  selectedDate: string;
  todayDate: string;
  refreshKey: number;
}

type SourceMode = 'archive' | 'live';

const STATUS_STYLES: Record<SettlementStatus, string> = {
  Win: 'bg-emerald-100 text-emerald-800 border-emerald-200',
  'Half Win': 'bg-emerald-100 text-emerald-800 border-emerald-200',
  Lost: 'bg-red-100 text-red-700 border-red-200',
  'Half Loss': 'bg-red-100 text-red-700 border-red-200',
  Void: 'bg-amber-100 text-amber-800 border-amber-200',
  Pending: 'bg-slate-100 text-slate-600 border-slate-200',
  Live: 'bg-sky-100 text-sky-700 border-sky-200',
};

function criteriaLabel(response: HitRateScreenResponse): string {
  const c = response.criteria;
  return `Hit rate >= ${c.minHitRate}% · > ${c.minPicks - 1} settled picks · odds >= ${fmtOdds(c.minOdds)}`;
}

function MarketRow({ row }: { row: HitRateScreenMarket }) {
  return (
    <tr className="border-t border-slate-100 align-top">
      <td className="px-3 py-2.5 text-sm text-slate-900">
        <div className="font-semibold">{row.label}</div>
        <div className="mt-0.5 text-xs text-slate-500">
          <MarketLabelText label={row.marketType} marketType={row.marketType} />
        </div>
      </td>
      <td className="px-3 py-2.5 text-right text-sm tabular-nums text-slate-700">{fmtCount(row.picks)}</td>
      <td className="px-3 py-2.5 text-right text-sm tabular-nums font-semibold text-slate-900">{fmtPercent(row.hitRate, 1)}</td>
      <td className="px-3 py-2.5 text-right text-sm tabular-nums text-slate-700">{fmtOdds(row.avgOdds)}</td>
      <td className={`px-3 py-2.5 text-right text-sm tabular-nums font-semibold ${pnlTone(row.roi)}`}>{fmtSignedPercent(row.roi, 1)}</td>
      <td className="px-3 py-2.5 text-right text-sm tabular-nums text-slate-700">{fmtCount(row.matchCount)}</td>
    </tr>
  );
}

function MatchCard({ match, dateIso }: { match: HitRateScreenMatch; dateIso: string }) {
  const { openFixture } = useMatchDetail();
  const [open, setOpen] = useState(false);
  return (
    <div className="rounded-xl border border-slate-200 bg-white p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">{match.competition}</p>
          <button
            type="button"
            onClick={() => openFixture?.({
              id: match.fixtureId,
              homeTeam: match.homeTeam,
              awayTeam: match.awayTeam,
              competition: match.competition,
              country: match.country,
              matchDate: match.matchDate,
              matchDateIso: dateIso,
              kickoffTime: match.kickoffTime,
              kickoffTimestamp: match.kickoffTimestamp ?? undefined,
              status: match.status,
              awaitingResult: false,
              score: match.score ? (() => { const [h,a]=match.score!.split('-').map(Number); return {home:Number.isFinite(h)?h:null, away:Number.isFinite(a)?a:null}; })() : undefined,
              venue: '',
              formHome: '',
              formAway: '',
              tacticalSummary: '',
              recommendedPickId: '',
              hasLiveOdds: true,
              markets: [],
            } as any)}
            className="mt-1 text-left text-base font-bold text-slate-900 hover:text-emerald-800 cursor-pointer"
          >
            {match.homeTeam} <span className="text-slate-400">vs</span> {match.awayTeam}
          </button>
          <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-slate-500">
            <span className="inline-flex items-center gap-1"><CalendarDays className="h-3.5 w-3.5" aria-hidden="true" />{match.matchDate} · {match.kickoffTime}</span>
            {match.score ? <span className="font-semibold text-slate-700">FT {match.score}</span> : <span className="rounded bg-slate-100 px-1.5 py-0.5 font-semibold text-slate-600">{match.status}</span>}
          </div>
        </div>
        <div className="flex items-center gap-2">
          <div className="rounded-lg bg-slate-50 border border-slate-200 px-3 py-2 text-right">
            <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Qualifying picks</p>
            <p className="text-lg font-bold tabular-nums text-slate-900">{match.picks.length}</p>
          </div>
          <button
            type="button"
            onClick={() => setOpen((v) => !v)}
            aria-expanded={open}
            aria-label={open ? `Hide details for ${match.homeTeam} vs ${match.awayTeam}` : `Show details for ${match.homeTeam} vs ${match.awayTeam}`}
            className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-600 hover:bg-slate-50 hover:text-slate-900 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-700"
            title={open ? 'Hide details' : 'Show details'}
          >
            <ChevronDown className={`h-4 w-4 transition-transform ${open ? 'rotate-180' : ''}`} aria-hidden="true" />
          </button>
        </div>
      </div>

      {open && (
        <div className="mt-3 space-y-3">
          <dl className="grid grid-cols-2 gap-x-4 gap-y-2 rounded-lg border border-slate-200 bg-slate-50/70 px-3 py-2.5 text-sm sm:grid-cols-4">
            <div className="min-w-0">
              <dt className="text-[11px] font-medium uppercase tracking-wide text-slate-500">Match</dt>
              <dd className="mt-0.5 truncate font-medium text-slate-800" title={`${match.homeTeam} vs ${match.awayTeam}`}>{match.homeTeam} vs {match.awayTeam}</dd>
            </div>
            <div className="min-w-0">
              <dt className="text-[11px] font-medium uppercase tracking-wide text-slate-500">Competition</dt>
              <dd className="mt-0.5 truncate font-medium text-slate-800" title={`${match.competition}${match.country ? ` · ${match.country}` : ''}`}>{match.competition}{match.country ? ` · ${match.country}` : ''}</dd>
            </div>
            <div className="min-w-0">
              <dt className="text-[11px] font-medium uppercase tracking-wide text-slate-500">Kickoff</dt>
              <dd className="mt-0.5 font-medium text-slate-800 tabular-nums">{match.matchDate} · {match.kickoffTime}</dd>
            </div>
            <div className="min-w-0">
              <dt className="text-[11px] font-medium uppercase tracking-wide text-slate-500">Status</dt>
              <dd className="mt-0.5 font-medium text-slate-800">{match.score ? `FT ${match.score}` : match.status}</dd>
            </div>
          </dl>

          <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
            {match.picks.map((pick) => (
              <div key={`${match.fixtureId}:${pick.selectionKey}:${pick.marketId}`} className="rounded-lg border border-emerald-200 bg-emerald-50/50 px-3 py-2.5">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="text-sm font-semibold text-slate-900">{pick.selectionLabel}</p>
                    <p className="mt-0.5 text-xs text-slate-500">
                      <MarketLabelText label={pick.marketType} marketType={pick.marketType} /> · {pick.marketLabel}
                    </p>
                  </div>
                  <span className="shrink-0 rounded bg-white border border-emerald-200 px-1.5 py-0.5 text-sm font-bold tabular-nums text-emerald-800">
                    {fmtOdds(pick.odds)}
                  </span>
                </div>
                <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-600">
                  <span>Hist. hit <span className="font-semibold text-slate-800">{fmtPercent(pick.historicalHitRate, 1)}</span></span>
                  <span>Sample <span className="font-semibold text-slate-800">{fmtCount(pick.historicalPicks)}</span></span>
                  <span>Avg odds <span className="font-semibold text-slate-800">{fmtOdds(pick.historicalAvgOdds)}</span></span>
                </div>
                <div className="mt-2 rounded-md border border-slate-200 bg-white px-2.5 py-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className={`rounded border px-1.5 py-0.5 text-[11px] font-semibold uppercase ${STATUS_STYLES[pick.status]}`}>{pick.status}</span>
                    <span className="text-xs text-slate-600">
                      Return (1u): <span className={`font-semibold ${pick.payoutPerUnit === null ? 'text-slate-500' : pick.payoutPerUnit > 1 ? 'text-emerald-700' : pick.payoutPerUnit === 1 ? 'text-amber-700' : 'text-red-700'}`}>
                        {pick.payoutPerUnit === null ? '-' : pick.payoutPerUnit.toFixed(2)}
                      </span>
                    </span>
                  </div>
                  <p className="mt-1.5 text-xs leading-relaxed text-slate-600">{pick.resultDetail}</p>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * Daily screen: finds markets that historically clear the hit-rate rule
 * (>=70% hit rate, >1000 settled picks, odds >= 1.20, all market parameters)
 * and lists today's matches offering those selections at the same odds floor.
 */
export function HitRateScreenView({ selectedDate, todayDate, refreshKey }: HitRateScreenViewProps) {
  const [mode, setMode] = useState<SourceMode>('archive');
  const [data, setData] = useState<HitRateScreenResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const [marketFilter, setMarketFilter] = useState<string>('all');

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    void (async () => {
      try {
        const result = await apiFetch<HitRateScreenResponse>('/api/analytics/hit-rate-screen', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ dateIso: selectedDate, live: mode === 'live', force: refreshKey > 0 && reload === 0 }),
        });
        if (!cancelled) setData(result);
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : 'Could not load the hit-rate screen.');
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [selectedDate, mode, refreshKey, reload]);

  useEffect(() => {
    setMarketFilter('all');
  }, [data?.dateIso]);

  const marketOptions = useMemo(() => data?.qualifiedMarkets ?? [], [data]);

  const filteredMarkets = useMemo(
    () => (data?.qualifiedMarkets ?? []).filter((row) => marketFilter === 'all' || row.key === marketFilter),
    [data, marketFilter]
  );

  const marketsWithMatches = useMemo(
    () => filteredMarkets.filter((row) => row.matchCount > 0),
    [filteredMarkets]
  );

  const filteredMatches = useMemo(() => {
    const matches = data?.matches ?? [];
    if (marketFilter === 'all') return matches;
    return matches
      .map((match) => ({ ...match, picks: match.picks.filter((p) => p.selectionKey === marketFilter) }))
      .filter((match) => match.picks.length > 0);
  }, [data, marketFilter]);

  return (
    <section aria-label="Hit-rate screen" className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wide text-emerald-700">Daily market screen</p>
          <h2 className="mt-1 text-2xl font-bold tracking-tight text-slate-900">High hit-rate markets</h2>
          <p className="mt-1 max-w-3xl text-sm text-slate-600">
            Markets that historically cleared the hit-rate rule across all market parameters, matched against fixtures on the selected matchday.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-lg border border-slate-200 bg-white p-1">
            <button type="button" onClick={() => setMode('archive')} className={`rounded-md px-3 py-1.5 text-xs font-semibold cursor-pointer ${mode === 'archive' ? 'bg-slate-900 text-white' : 'text-slate-600 hover:bg-slate-50'}`}>
              Archive
            </button>
            <button type="button" onClick={() => setMode('live')} className={`inline-flex items-center gap-1 rounded-md px-3 py-1.5 text-xs font-semibold cursor-pointer ${mode === 'live' ? 'bg-emerald-700 text-white' : 'text-slate-600 hover:bg-slate-50'}`}>
              <Radio className="h-3.5 w-3.5" aria-hidden="true" /> Live
            </button>
          </div>
          <button type="button" onClick={() => setReload((n) => n + 1)} className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer">
            Reload
          </button>
        </div>
      </div>

      {loading && !data ? (
        <LoadingState label="Building hit-rate screen..." count={5} />
      ) : error ? (
        <ErrorState title="Could not load hit-rate screen" description={error} onRetry={() => setReload((n) => n + 1)} />
      ) : !data ? null : (
        <>
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            <DataCard title="Rule" subtitle="Historical qualification">
              <p className="text-sm font-semibold text-slate-900">Hit rate &gt;= {data.criteria.minHitRate}%</p>
              <p className="mt-1 text-sm text-slate-600">&gt; {fmtCount(data.criteria.minPicks - 1)} settled picks</p>
              <p className="mt-1 text-sm text-slate-600">Odds &gt;= {fmtOdds(data.criteria.minOdds)}</p>
            </DataCard>
            <DataCard title="Historical study" subtitle="All market parameters">
              <p className="text-2xl font-bold tabular-nums text-slate-900">{fmtCount(data.study.samplePicks)}</p>
              <p className="mt-1 text-sm text-slate-600">settled picks across {fmtCount(data.study.sampleDates)} matchdays</p>
              <p className="mt-1 text-xs text-slate-500">{data.study.firstDateIso ?? '-'} to {data.study.lastDateIso ?? '-'}</p>
            </DataCard>
            <DataCard title="Qualifying markets" subtitle="Cleared the rule">
              <p className="text-2xl font-bold tabular-nums text-slate-900">{fmtCount(data.qualifiedMarkets.length)}</p>
              <p className="mt-1 text-sm text-slate-600">{fmtCount(marketsWithMatches.length)} with matches on {data.dateIso}</p>
            </DataCard>
            <DataCard title="Matchday matches" subtitle={data.source === 'live' ? 'Live slate' : 'Archived slate'}>
              <p className="text-2xl font-bold tabular-nums text-slate-900">{fmtCount(filteredMatches.length)}</p>
              <p className="mt-1 text-sm text-slate-600">fixtures with {fmtCount(filteredMatches.reduce((n, m) => n + m.picks.length, 0))} qualifying pick(s)</p>
              <p className="mt-1 text-xs text-slate-500">Scanned {fmtCount(data.fixturesScanned)} fixtures</p>
            </DataCard>
          </div>

          <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
            <div className="flex items-start gap-2">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <div>
                <p className="font-semibold">Read this as a hit-rate screen, not a value signal.</p>
                <p className="mt-1 text-amber-800">
                  High hit rate can still lose money at short prices. At odds {fmtOdds(data.criteria.minOdds)} the break-even hit rate is {fmtPercent(100 / data.criteria.minOdds, 1)}. Check the historical ROI column before treating any market as an edge.
                </p>
              </div>
            </div>
          </div>

          <DataCard
            title="Qualifying markets"
            subtitle={criteriaLabel(data)}
            actions={
              <label className="flex items-center gap-2 text-xs text-slate-600">
                <span className="font-semibold text-slate-500">Market</span>
                <select
                  value={marketFilter}
                  onChange={(e) => setMarketFilter(e.target.value)}
                  className="rounded-md border border-slate-300 bg-white px-2 py-1.5 text-xs text-slate-700"
                >
                  <option value="all">All markets</option>
                  {marketOptions.map((row) => (
                    <option key={row.key} value={row.key}>{row.label} ({row.hitRate?.toFixed(1)}%)</option>
                  ))}
                </select>
              </label>
            }
          >
            {filteredMarkets.length === 0 ? (
              <EmptyState title="No markets qualify" description="No market met the hit-rate, sample-size and odds-floor rule in the historical study." />
            ) : (
              <div className="overflow-x-auto">
                <table className="min-w-full text-left">
                  <thead>
                    <tr className="border-b border-slate-200 text-xs font-semibold uppercase tracking-wide text-slate-500">
                      <th className="px-3 py-2">Market</th>
                      <th className="px-3 py-2 text-right">Picks</th>
                      <th className="px-3 py-2 text-right">Hit rate</th>
                      <th className="px-3 py-2 text-right">Avg odds</th>
                      <th className="px-3 py-2 text-right">ROI</th>
                      <th className="px-3 py-2 text-right">Matches today</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredMarkets.map((row) => <MarketRow key={row.key} row={row} />)}
                  </tbody>
                </table>
              </div>
            )}
          </DataCard>

          <div className="space-y-3">
            <div className="flex items-center justify-between gap-3">
              <div>
                <h3 className="text-lg font-bold text-slate-900">Matches for {data.dateIso}</h3>
                <p className="text-sm text-slate-500">Fixtures offering at least one qualifying market at odds &gt;= {fmtOdds(data.criteria.minOdds)}.</p>
              </div>
              {loading && <InlineLoading label="Refreshing..." />}
            </div>
            {filteredMatches.length === 0 ? (
              <EmptyState title="No matches qualify for this filter" description="No scanned fixtures offer the selected market at the odds floor on this date. Try another market, date, or Live mode." />
            ) : (
              <div className="space-y-3">
                {filteredMatches.map((match) => <MatchCard key={match.fixtureId} match={match} dateIso={data.dateIso} />)}
              </div>
            )}
          </div>

          <details className="rounded-xl border border-slate-200 bg-white">
            <summary className="cursor-pointer px-4 py-3 text-sm font-semibold text-slate-700">Method and caveats</summary>
            <ul className="space-y-2 border-t border-slate-200 px-4 py-3 text-sm text-slate-600">
              {data.caveats.map((caveat) => <li key={caveat} className="flex gap-2"><span className="mt-1 h-1.5 w-1.5 shrink-0 rounded-full bg-slate-400" aria-hidden="true" />{caveat}</li>)}
            </ul>
          </details>
        </>
      )}
    </section>
  );
}
