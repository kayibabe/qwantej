import { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, CalendarDays, ChevronDown } from 'lucide-react';
import type { RulebookMatch, RulebookRuleStat, RulebookScreenResponse } from '../../types/analytics.ts';
import type { SettlementStatus } from '../../types/fixtures.ts';
import { apiFetch } from '../../utils/api.ts';
import { fmtCount, fmtOdds, fmtPercent, fmtSignedPercent } from '../../utils/format.ts';
import { pnlTone } from '../../utils/uiTone.ts';

import { MarketLabelText } from '../ui/MarketLabel.tsx';
import { ErrorState, LoadingState } from '../ui/States.tsx';
import { useMatchDetail } from '../fixtures/MatchDetailProvider.tsx';

interface Props { selectedDate: string; todayDate: string; refreshKey: number; }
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

function RuleRow({ r }: { r: RulebookRuleStat }) {
  return (
    <tr className="border-t border-slate-100">
      <td className="px-3 py-2.5 text-sm">
        <div className="font-semibold text-slate-900">{r.label} <span className="ml-1 text-[10px] font-mono text-slate-400">{r.id}</span></div>
        <div className="text-xs text-slate-500">{r.minOdds.toFixed(2)}-{r.maxOdds.toFixed(2)} · {r.note}</div>
      </td>
      <td className="px-3 py-2.5 text-right text-sm tabular-nums">{fmtCount(r.picks)}</td>
      <td className="px-3 py-2.5 text-right text-sm tabular-nums font-semibold">{fmtPercent(r.hitRate, 1)}</td>
      <td className="px-3 py-2.5 text-right text-sm tabular-nums text-slate-500">{fmtPercent(r.breakEvenHitRate, 1)}</td>
      <td className="px-3 py-2.5 text-right text-sm tabular-nums">{fmtOdds(r.avgOdds)}</td>
      <td className={`px-3 py-2.5 text-right text-sm tabular-nums font-semibold ${pnlTone(r.roi)}`}>{fmtSignedPercent(r.roi, 1)}</td>
      <td className="px-3 py-2.5 text-right text-sm tabular-nums">{fmtCount(r.matchesToday)}</td>
      <td className="px-3 py-2.5 text-right text-xs">{r.qualified ? <span className="rounded bg-emerald-100 px-1.5 py-0.5 font-semibold text-emerald-800">Active</span> : <span className="rounded bg-slate-100 px-1.5 py-0.5 font-semibold text-slate-500">Off</span>}</td>
    </tr>
  );
}

function MatchCard({ match, dateIso }: { match: RulebookMatch; dateIso: string }) {
  const { openFixture } = useMatchDetail();
  const [open, setOpen] = useState(false);
  return (
    <div className="rounded-xl border border-slate-200 bg-white p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">{match.competition}</p>
          <button type="button" onClick={() => openFixture?.({ id: match.fixtureId, homeTeam: match.homeTeam, awayTeam: match.awayTeam, competition: match.competition, country: match.country, matchDate: match.matchDate, matchDateIso: dateIso, kickoffTime: match.kickoffTime, kickoffTimestamp: match.kickoffTimestamp ?? undefined, status: match.status, awaitingResult: false, venue: '', formHome: '', formAway: '', tacticalSummary: '', recommendedPickId: '', hasLiveOdds: true, markets: [] } as any)} className="mt-1 text-left text-base font-bold text-slate-900 hover:text-emerald-800 cursor-pointer">
            {match.homeTeam} <span className="text-slate-400">vs</span> {match.awayTeam}
          </button>
          <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-slate-500">
            <span className="inline-flex items-center gap-1"><CalendarDays className="h-3.5 w-3.5" aria-hidden="true" />{match.matchDate} · {match.kickoffTime}</span>
            {match.score ? <span className="font-semibold text-slate-700">FT {match.score}</span> : <span className="rounded bg-slate-100 px-1.5 py-0.5 font-semibold text-slate-600">{match.status}</span>}
          </div>
        </div>
        <div className="flex items-center gap-2">
          <div className="rounded-lg bg-slate-50 border border-slate-200 px-3 py-2 text-right">
            <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Picks</p>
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
            {match.picks.map((p) => (
              <div key={p.fixtureId + ':' + p.selectionKey + ':' + p.marketId} className="rounded-lg border border-emerald-200 bg-emerald-50/50 px-3 py-2.5">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="text-sm font-semibold text-slate-900">{p.selectionLabel}</p>
                    <p className="mt-0.5 text-xs text-slate-500">{p.ruleId} · {p.ruleMinOdds.toFixed(2)}-{p.ruleMaxOdds.toFixed(2)} · <MarketLabelText label={p.marketType} marketType={p.marketType} /></p>
                  </div>
                  <span className="shrink-0 rounded bg-white border border-emerald-200 px-1.5 py-0.5 text-sm font-bold tabular-nums text-emerald-800">{fmtOdds(p.odds)}</span>
                </div>
                <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-xs text-slate-600">
                  <span>Hist. hit <span className="font-semibold text-slate-800">{fmtPercent(p.historicalHitRate, 1)}</span></span>
                  <span>BE <span className="font-semibold text-slate-800">{fmtPercent(p.breakEvenHitRate, 1)}</span></span>
                  <span>Hist. ROI <span className={`font-semibold ${pnlTone(p.historicalRoi)}`}>{fmtSignedPercent(p.historicalRoi, 1)}</span></span>
                </div>
                {p.context?.totalXg != null && (
                  <div className="mt-1 text-[11px] text-slate-500">xG {p.context.xgHome?.toFixed(2)}-{p.context.xgAway?.toFixed(2)} (tot {p.context.totalXg?.toFixed(2)}, min {p.context.minXg?.toFixed(2)})</div>
                )}
                <div className="mt-2 rounded-md border border-slate-200 bg-white px-2.5 py-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className={`rounded border px-1.5 py-0.5 text-[11px] font-semibold uppercase ${STATUS_STYLES[p.status]}`}>{p.status}</span>
                    <span className="text-xs text-slate-600">Return (1u): <span className={`font-semibold ${p.payoutPerUnit === null ? 'text-slate-500' : p.payoutPerUnit > 1 ? 'text-emerald-700' : p.payoutPerUnit === 1 ? 'text-amber-700' : 'text-red-700'}`}>{p.payoutPerUnit === null ? '-' : p.payoutPerUnit.toFixed(2)}</span></span>
                  </div>
                  <p className="mt-1.5 text-xs leading-relaxed text-slate-600">{p.resultDetail}</p>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

export function RulebookView({ selectedDate, refreshKey }: Props) {
  const [mode, setMode] = useState<SourceMode>('archive');
  const [data, setData] = useState<RulebookScreenResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    void (async () => {
      try {
        const result = await apiFetch<RulebookScreenResponse>('/api/analytics/rulebook', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ dateIso: selectedDate, live: mode === 'live', force: refreshKey > 0 && reload === 0 }),
        });
        if (!cancelled) setData(result);
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : 'Could not load the daily stats screen.');
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [selectedDate, mode, refreshKey, reload]);

  const totals = data?.monitor.totals;
  const settledPicks = useMemo(() => (data?.matches ?? []).flatMap((m) => m.picks).filter((p) => p.status !== 'Pending' && p.status !== 'Live'), [data]);
  const settledWins = settledPicks.filter((p) => p.status === 'Win' || p.status === 'Half Win').length;
  const settledLosses = settledPicks.filter((p) => p.status === 'Lost' || p.status === 'Half Loss').length;
  const settledReturn = settledPicks.reduce((s, p) => s + (p.payoutPerUnit ?? 0), 0);
  const settledRoi = settledPicks.length > 0 ? ((settledReturn - settledPicks.length) / settledPicks.length) * 100 : null;

  if (loading && !data) return <LoadingState label="Loading daily stats screen..." count={5} />;
  if (error && !data) return <ErrorState title="Could not load daily stats screen" description={error} onRetry={() => setReload((n) => n + 1)} />;
  if (!data) return null;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="text-[11px] font-bold uppercase tracking-wider text-emerald-700">Daily stats screen</p>
          <h2 className="mt-1 text-xl font-bold text-slate-900">Merged screen + monitor</h2>
          <p className="mt-1 max-w-3xl text-sm leading-relaxed text-slate-600">
            80% acca odds windows + fixed-rules xG/league guards, qualified by hit-rate history (reviewed day excluded). Shows break-even vs hit rate so frequency is not confused with edge.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <select value={mode} onChange={(e) => setMode(e.target.value as SourceMode)} className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-700">
            <option value="archive">Archive</option>
            <option value="live">Live slate</option>
          </select>
          <button type="button" onClick={() => setReload((n) => n + 1)} className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50">Reload</button>
        </div>
      </div>

      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
        {[
          { label: 'Matches (day)', value: fmtCount(data.fixturesWithMatches), detail: `${fmtCount(data.matchedPickCount)} qualifying picks`, tone: 'text-slate-900' },
          { label: 'Day hit rate', value: fmtPercent(settledPicks.length > 0 ? (settledWins / settledPicks.length) * 100 : null, 1), detail: `${settledWins}W-${settledLosses}L settled`, tone: 'text-slate-900' },
          { label: 'Day ROI (1u)', value: fmtSignedPercent(settledRoi, 1), detail: settledPicks.length > 0 ? `return ${settledReturn.toFixed(2)}u` : 'No settled picks yet', tone: pnlTone(settledRoi) },
          { label: 'Monitor hit rate', value: fmtPercent(totals?.hitRate ?? null, 1), detail: `${fmtCount(totals?.settled ?? 0)} settled picks`, tone: 'text-slate-900' },
          { label: 'Monitor ROI (1u)', value: fmtSignedPercent(totals?.roi ?? null, 1), detail: `P/L ${(totals?.pnl ?? 0).toFixed(2)}u`, tone: pnlTone(totals?.roi ?? null) },
        ].map((card) => (
          <div key={card.label} className="rounded-xl border border-slate-200 bg-white px-4 py-3">
            <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">{card.label}</p>
            <p className={`mt-1 text-2xl font-bold tabular-nums ${card.tone}`}>{card.value}</p>
            <p className="mt-1 text-xs text-slate-500">{card.detail}</p>
          </div>
        ))}
      </div>

      <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
        <div className="flex items-start gap-2">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <div>
            <p className="font-semibold">Frequency ≠ edge</p>
            <ul className="mt-1 list-disc space-y-1 pl-5 text-amber-900/90">
              {data.caveats.map((c) => <li key={c}>{c}</li>)}
            </ul>
          </div>
        </div>
      </div>

      <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
        <div className="border-b border-slate-200 px-4 py-3">
          <h3 className="text-sm font-bold text-slate-900">Daily stats screen ({data.rulebookVersion})</h3>
          <p className="text-xs text-slate-500">Qualified on history excluding {data.excludedDateIso}. BE = break-even hit rate at avg odds.</p>
        </div>
        <div className="overflow-x-auto">
          <table className="min-w-full text-left">
            <thead className="bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
              <tr>
                <th className="px-3 py-2.5">Rule</th>
                <th className="px-3 py-2.5 text-right">Picks</th>
                <th className="px-3 py-2.5 text-right">Hit</th>
                <th className="px-3 py-2.5 text-right">BE</th>
                <th className="px-3 py-2.5 text-right">Avg odds</th>
                <th className="px-3 py-2.5 text-right">ROI</th>
                <th className="px-3 py-2.5 text-right">Today</th>
                <th className="px-3 py-2.5 text-right">Status</th>
              </tr>
            </thead>
            <tbody>
              {data.rules.map((r) => <RuleRow key={r.id} r={r} />)}
            </tbody>
          </table>
        </div>
      </div>

      <div className="space-y-3">
        <div className="flex items-end justify-between gap-3">
          <div>
            <h3 className="text-sm font-bold text-slate-900">Qualifying matches ({fmtCount(data.matches.length)})</h3>
            <p className="text-xs text-slate-500">Archive date {data.dateIso}. Study: {data.study.sampleDates} dates, {fmtCount(data.study.samplePicks)} settled samples.</p>
          </div>
        </div>
        {data.matches.length === 0 ? (
          <div className="rounded-xl border border-slate-200 bg-white px-4 py-8 text-center text-sm text-slate-500">No qualifying matches for this date.</div>
        ) : (
          data.matches.map((m) => <MatchCard key={m.fixtureId} match={m} dateIso={data.dateIso} />)
        )}
      </div>
    </div>
  );
}
