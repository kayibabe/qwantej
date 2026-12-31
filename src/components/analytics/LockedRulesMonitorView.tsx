import { useEffect, useMemo, useState } from 'react';
import { apiFetch } from '../../utils/api.ts';
import { fmtOdds, fmtPercent, fmtSignedPercent } from '../../utils/format.ts';
import { pnlTone } from '../../utils/uiTone.ts';
// (summary cards rendered inline)
import { EmptyState, ErrorState, LoadingState } from '../ui/States.tsx';
import { useMatchDetail } from '../fixtures/MatchDetailProvider.tsx';
import type { Fixture } from '../../types/fixtures.ts';

interface LockedRuleLeg {
  dateIso: string;
  fixtureId: string;
  homeTeam: string;
  awayTeam: string;
  competition: string;
  kickoffTime: string;
  marketLabel: string;
  odds: number;
  bookmaker: string;
  totalXg: number;
  minXg: number;
  xgGap: number;
  ruleVersion: string;
  settled: boolean;
  won: boolean | null;
  score: string | null;
  totalGoals: number | null;
  fwStatus: string;
  fwConfidence: string;
  fwEdge: number | null;
  fwEv: number | null;
  fwReasons: string[];
}

interface LockedRulesDaySummary {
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

interface LockedRulesMonitorResponse {
  ruleVersion: string;
  fromDate: string | null;
  toDate: string | null;
  days: LockedRulesDaySummary[];
  legs: LockedRuleLeg[];
  totals: LockedRulesDaySummary;
}

interface Props {
  refreshKey: number;
}

function toIsoDate(d: Date): string {
  return d.toISOString().slice(0, 10);
}

function defaultFrom(): string {
  const d = new Date();
  d.setDate(d.getDate() - 13);
  return toIsoDate(d);
}

function friendlyFwStatus(status: string): string {
  switch (status) {
    case 'QUALIFIED': return 'Good value';
    case 'REJECTED': return 'No value';
    case 'CONDITIONAL_REVIEW': return 'Needs review';
    case 'NO_DECISION': return 'Not checked';
    default: return status || '-';
  }
}

function summarizeLegs(items: LockedRuleLeg[]) {
  const settled = items.filter((l) => l.settled);
  const wins = settled.filter((l) => l.won === true).length;
  const losses = settled.filter((l) => l.won === false).length;
  const stake = settled.length;
  const returns = settled.reduce((acc, l) => acc + (l.won ? l.odds : 0), 0);
  const pnl = returns - stake;
  const avgOdds = settled.length > 0 ? settled.reduce((a, l) => a + l.odds, 0) / settled.length : null;
  return {
    picks: items.length,
    settled: settled.length,
    wins,
    losses,
    hitRate: settled.length > 0 ? (wins / settled.length) * 100 : null,
    avgOdds,
    roi: stake > 0 ? (pnl / stake) * 100 : null,
    pnl,
  };
}

function friendlyReason(reason: string): string {
  const map: Record<string, string> = {
    INSUFFICIENT_CONFIDENCE: 'Not enough data',
    INSUFFICIENT_DATA: 'Not enough data',
    EDGE_OUTLIER: 'Unusual price',
    INCOMPLETE_MARKET: 'Missing market info',
    EDGE_BELOW_MIN: 'Edge too small',
    NON_POSITIVE_EV: 'No value at this price',
    STRESS_EV_NON_POSITIVE: 'Risky at this price',
    ODDS_BELOW_MIN: 'Odds too low',
    DATA_QUALITY_FAILURE: 'Data issue',
  };
  return map[reason] ?? reason.replaceAll('_', ' ').toLowerCase();
}

export function LockedRulesMonitorView({ refreshKey }: Props) {
  const [fromDate, setFromDate] = useState(defaultFrom());
  const [toDate, setToDate] = useState(toIsoDate(new Date()));
  const [data, setData] = useState<LockedRulesMonitorResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedDate, setSelectedDate] = useState<string | null>(null);
  const [daysOpen, setDaysOpen] = useState(false);
  const todayIso = toIsoDate(new Date());
  const [openGroups, setOpenGroups] = useState<Set<string>>(() => new Set([`year:${todayIso.slice(0,4)}`, `month:${todayIso.slice(0,7)}`, `date:${todayIso}`]));

  function toggleGroup(key: string) {
    setOpenGroups((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key); else next.add(key);
      return next;
    });
  }
  const { openFixture } = useMatchDetail();
  const [fixtureCache] = useState(() => new Map<string, Fixture[]>());

  async function openMatch(leg: LockedRuleLeg) {
    if (!openFixture) return;
    try {
      let fixtures = fixtureCache.get(leg.dateIso);
      if (!fixtures) {
        const res = await apiFetch<{ fixtures?: Fixture[] }>('/api/fixtures/today', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ date: leg.dateIso }),
        });
        fixtures = res.fixtures ?? [];
        fixtureCache.set(leg.dateIso, fixtures);
      }
      const found = fixtures.find((f) => f.id === leg.fixtureId);
      if (found) {
        openFixture(found);
        return;
      }
    } catch {
      // fall through to minimal fixture
    }
    // fallback minimal
    openFixture({
      id: leg.fixtureId,
      homeTeam: leg.homeTeam,
      awayTeam: leg.awayTeam,
      competition: leg.competition,
      country: '',
      matchDate: leg.dateIso,
      matchDateIso: leg.dateIso,
      kickoffTime: leg.kickoffTime,
      status: 'FT',
      awaitingResult: false,
      score: leg.score ? (() => { const [h,a]=leg.score!.split('-').map(Number); return {home:Number.isFinite(h)?h:null, away:Number.isFinite(a)?a:null}; })() : undefined,
      venue: '',
      formHome: '',
      formAway: '',
      tacticalSummary: '',
      recommendedPickId: '',
      hasLiveOdds: false,
      markets: [],
    } as unknown as Fixture);
  }

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    void (async () => {
      try {
        const result = await apiFetch<LockedRulesMonitorResponse>('/api/analytics/locked-rules', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ fromDate, toDate, includeLegs: true }),
        });
        if (!cancelled) {
          setData(result);
          setSelectedDate((prev) => prev && result.days.some((d) => d.dateIso === prev) ? prev : (result.days[0]?.dateIso ?? null));
        }
      } catch (e) {
        if (!cancelled) setError(e instanceof Error ? e.message : 'Failed to load locked-rules monitor.');
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [fromDate, toDate, refreshKey]);

  const legs = useMemo(() => {
    if (!data) return [];
    if (!selectedDate) return data.legs;
    return data.legs.filter((l) => l.dateIso === selectedDate);
  }, [data, selectedDate]);

  const groupedLegs = useMemo(() => {
    const byYear = new Map<string, Map<string, Map<string, LockedRuleLeg[]>>>();
    for (const leg of legs) {
      const year = leg.dateIso.slice(0, 4);
      const month = leg.dateIso.slice(0, 7); // YYYY-MM
      const day = leg.dateIso;
      if (!byYear.has(year)) byYear.set(year, new Map());
      const months = byYear.get(year)!;
      if (!months.has(month)) months.set(month, new Map());
      const days = months.get(month)!;
      if (!days.has(day)) days.set(day, []);
      days.get(day)!.push(leg);
    }
    // sort desc
    return [...byYear.entries()]
      .sort((a, b) => b[0].localeCompare(a[0]))
      .map(([year, months]) => ({
        year,
        months: [...months.entries()]
          .sort((a, b) => b[0].localeCompare(a[0]))
          .map(([month, days]) => ({
            month,
            days: [...days.entries()]
              .sort((a, b) => b[0].localeCompare(a[0]))
              .map(([day, items]) => ({ day, items })),
          })),
      }));
  }, [legs]);

  if (loading && !data) return <LoadingState label="Loading locked-rules monitor..." count={5} />;
  if (error && !data) return <ErrorState title="Could not load locked-rules monitor" description={error} />;
  if (!data) return <EmptyState title="No data" description="No locked-rules data available for this range." />;

  return (
    <section aria-label="Locked rules monitor" className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wide text-emerald-700">Daily monitor</p>
          <h2 className="mt-1 text-2xl font-bold tracking-tight text-slate-900">Locked rules</h2>
          <p className="mt-1 max-w-3xl text-sm text-slate-600">
            Tracks our fixed picks (Over 1.5 Goals and Under 4.5 Goals, with expected-goals checks, no 1st/2nd-half markets, and no risky leagues). Main thing to watch: profit and value, not just win rate. Rule version: <span className="font-semibold text-slate-800">{data.ruleVersion}</span>.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <label className="text-xs text-slate-600">From <input type="date" value={fromDate} onChange={(e) => setFromDate(e.target.value)} className="ml-1 rounded border border-slate-300 px-2 py-1 text-sm" /></label>
          <label className="text-xs text-slate-600">To <input type="date" value={toDate} onChange={(e) => setToDate(e.target.value)} className="ml-1 rounded border border-slate-300 px-2 py-1 text-sm" /></label>
        </div>
      </div>

      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
        {[
          { label: 'Picks (settled)', value: `${data.totals.settled}`, hint: `${data.totals.pending} pending`, tone: 'text-slate-900' },
          { label: 'Wins / Losses', value: `${data.totals.wins}W-${data.totals.losses}L`, hint: '', tone: 'text-slate-900' },
          { label: 'Hit rate', value: fmtPercent(data.totals.hitRate, 1), hint: 'settled legs', tone: 'text-slate-900' },
          { label: 'Flat 1u ROI', value: fmtSignedPercent(data.totals.roi, 1), hint: `P&L ${data.totals.pnl.toFixed(2)}u`, tone: pnlTone(data.totals.roi) },
          { label: 'Avg odds', value: fmtOdds(data.totals.avgOdds), hint: 'settled legs', tone: 'text-slate-900' },
        ].map((card) => (
          <div key={card.label} className="rounded-xl border border-slate-200 bg-white px-4 py-3">
            <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">{card.label}</p>
            <p className={`mt-1 text-2xl font-bold tabular-nums ${card.tone}`}>{card.value}</p>
            {card.hint ? <p className="mt-1 text-xs text-slate-500">{card.hint}</p> : null}
          </div>
        ))}
      </div>

      <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
        <button type="button" onClick={() => setDaysOpen((v) => !v)} className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left hover:bg-slate-50 cursor-pointer">
          <span className="inline-flex items-center gap-2 text-sm font-semibold text-slate-900">
            <span className={`transition-transform ${daysOpen ? 'rotate-90' : ''}`} aria-hidden="true">{'>'}</span>
            Daily results ({data.days.length} days)
          </span>
          <span className="text-xs text-slate-500">{daysOpen ? 'Collapse' : 'Expand'}</span>
        </button>
        {daysOpen && (
        <div className="overflow-x-auto border-t border-slate-200">
          <table className="min-w-full text-sm">
            <thead className="bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
              <tr>
                <th className="px-3 py-2 text-left">Date</th>
                <th className="px-3 py-2 text-right">Picks</th>
                <th className="px-3 py-2 text-right">W-L</th>
                <th className="px-3 py-2 text-right">Hit%</th>
                <th className="px-3 py-2 text-right">Avg odds</th>
                <th className="px-3 py-2 text-right">ROI (1u)</th>
                <th className="px-3 py-2 text-right">P&L</th>
              </tr>
            </thead>
            <tbody>
              {data.days.map((day) => (
                <tr key={day.dateIso} className={`border-t border-slate-100 cursor-pointer hover:bg-slate-50 ${selectedDate === day.dateIso ? 'bg-emerald-50/50' : ''}`} onClick={() => setSelectedDate(day.dateIso)}>
                  <td className="px-3 py-2 font-medium text-slate-900">{day.dateIso}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{day.settled}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{day.wins}-{day.losses}</td>
                  <td className="px-3 py-2 text-right tabular-nums font-semibold">{fmtPercent(day.hitRate, 1)}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{fmtOdds(day.avgOdds)}</td>
                  <td className={`px-3 py-2 text-right tabular-nums font-semibold ${pnlTone(day.roi)}`}>{fmtSignedPercent(day.roi, 1)}</td>
                  <td className={`px-3 py-2 text-right tabular-nums ${pnlTone(day.pnl)}`}>{day.pnl.toFixed(2)}</td>
                </tr>
              ))}
              {data.days.length === 0 && (
                <tr><td colSpan={7} className="px-3 py-6 text-center text-sm text-slate-500">No settled locked-rule picks in this range.</td></tr>
              )}
            </tbody>
          </table>
        </div>
        )}
      </div>

      <div className="flex items-center justify-between gap-3">
        <h3 className="text-sm font-semibold text-slate-900">Matches {selectedDate ? `(${selectedDate})` : '(all dates)'} - {legs.length}</h3>
        {selectedDate && <button type="button" onClick={() => setSelectedDate(null)} className="text-xs font-semibold text-emerald-700 hover:text-emerald-800 cursor-pointer">Show all dates</button>}
      </div>

      <div className="space-y-3">
        {groupedLegs.length === 0 && (
          <div className="rounded-xl border border-slate-200 bg-white px-3 py-6 text-center text-sm text-slate-500">No matches for this selection.</div>
        )}
        {groupedLegs.map((yg) => {
          const yearKey = `year:${yg.year}`;
          const yearOpen = openGroups.has(yearKey);
          const yearItems = yg.months.flatMap((m) => m.days.flatMap((d) => d.items));
          const ys = summarizeLegs(yearItems);
          return (
            <div key={yg.year} className="rounded-xl border border-slate-200 bg-white overflow-hidden">
              <button type="button" onClick={() => toggleGroup(yearKey)} className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left hover:bg-slate-50 cursor-pointer">
                <span className="inline-flex items-center gap-2 text-sm font-bold text-slate-900">
                  <span className={`transition-transform ${yearOpen ? 'rotate-90' : ''}`} aria-hidden="true">{'>'}</span>
                  {yg.year}
                </span>
                <span className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-600">
                  <span>{ys.settled} picks</span>
                  <span className="font-semibold text-slate-800">{ys.wins}W-{ys.losses}L</span>
                  <span>Hit {fmtPercent(ys.hitRate, 1)}</span>
                  <span>Avg odds {fmtOdds(ys.avgOdds)}</span>
                  <span className={`font-semibold ${pnlTone(ys.roi)}`}>ROI {fmtSignedPercent(ys.roi, 1)}</span>
                  <span className={pnlTone(ys.pnl)}>P&L {ys.pnl.toFixed(2)}u</span>
                </span>
              </button>
              {yearOpen && (
                <div className="border-t border-slate-200 divide-y divide-slate-200">
                  {yg.months.map((mg) => {
                    const monthKey = `month:${mg.month}`;
                    const monthOpen = openGroups.has(monthKey);
                    const monthLabel = new Date(mg.month + '-01T00:00:00').toLocaleString('en-GB', { month: 'long', year: 'numeric' });
                    const monthItems = mg.days.flatMap((d) => d.items);
                    const ms = summarizeLegs(monthItems);
                    return (
                      <div key={mg.month}>
                        <button type="button" onClick={() => toggleGroup(monthKey)} className="flex w-full items-center justify-between gap-3 px-4 py-2.5 text-left bg-slate-50 hover:bg-slate-100 cursor-pointer">
                          <span className="inline-flex items-center gap-2 text-sm font-semibold text-slate-800">
                            <span className={`transition-transform ${monthOpen ? 'rotate-90' : ''}`} aria-hidden="true">{'>'}</span>
                            {monthLabel}
                          </span>
                          <span className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-600">
                            <span>{ms.settled} picks</span>
                            <span className="font-semibold text-slate-800">{ms.wins}W-{ms.losses}L</span>
                            <span>Hit {fmtPercent(ms.hitRate, 1)}</span>
                            <span>Avg odds {fmtOdds(ms.avgOdds)}</span>
                            <span className={`font-semibold ${pnlTone(ms.roi)}`}>ROI {fmtSignedPercent(ms.roi, 1)}</span>
                            <span className={pnlTone(ms.pnl)}>P&L {ms.pnl.toFixed(2)}u</span>
                          </span>
                        </button>
                        {monthOpen && (
                          <div className="divide-y divide-slate-100">
                            {mg.days.map((dg) => {
                              const dayKey = `date:${dg.day}`;
                              const dayOpen = openGroups.has(dayKey);
                              const dayLabel = new Date(dg.day + 'T00:00:00').toLocaleDateString('en-GB', { weekday: 'short', day: '2-digit', month: 'short', year: 'numeric' });
                              const isToday = dg.day === todayIso;
                              const ds = summarizeLegs(dg.items);
                              return (
                                <div key={dg.day}>
                                  <button type="button" onClick={() => toggleGroup(dayKey)} className={`flex w-full items-center justify-between gap-3 px-4 py-2.5 text-left hover:bg-slate-50 cursor-pointer ${isToday ? 'bg-emerald-50/40' : ''}`}>
                                    <span className="inline-flex items-center gap-2 text-sm font-medium text-slate-900">
                                      <span className={`transition-transform ${dayOpen ? 'rotate-90' : ''}`} aria-hidden="true">{'>'}</span>
                                      {dayLabel}{isToday ? <span className="rounded bg-emerald-100 px-1.5 py-0.5 text-[11px] font-semibold text-emerald-800">Today</span> : null}
                                    </span>
                                    <span className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-600">
                                      <span>{ds.settled} picks</span>
                                      <span className="font-semibold text-slate-800">{ds.wins}W-{ds.losses}L</span>
                                      <span>Hit {fmtPercent(ds.hitRate, 1)}</span>
                                      <span>Avg odds {fmtOdds(ds.avgOdds)}</span>
                                      <span className={`font-semibold ${pnlTone(ds.roi)}`}>ROI {fmtSignedPercent(ds.roi, 1)}</span>
                                      <span className={pnlTone(ds.pnl)}>P&L {ds.pnl.toFixed(2)}u</span>
                                    </span>
                                  </button>
                                  {dayOpen && (
                                    <div className="overflow-x-auto border-t border-slate-100">
                                      <table className="min-w-full text-sm">
                                        <thead className="bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
                                          <tr>
                                            <th className="px-3 py-2 text-left">Result</th>
                                            <th className="px-3 py-2 text-left">Match</th>
                                            <th className="px-3 py-2 text-left">Market</th>
                                            <th className="px-3 py-2 text-right">Odds</th>
                                            <th className="px-3 py-2 text-left">Score</th>
                                            <th className="px-3 py-2 text-right">Expected goals (lowest team)</th>
                                            <th className="px-3 py-2 text-left">Value check</th>
                                            <th className="px-3 py-2 text-right">Price edge</th>
                                            <th className="px-3 py-2 text-right">Value</th>
                                          </tr>
                                        </thead>
                                        <tbody>
                                          {dg.items.map((leg) => {
                                            const res = !leg.settled ? 'Waiting' : leg.won ? 'WIN' : 'LOSS';
                                            const resTone = res === 'WIN' ? 'text-emerald-700' : res === 'LOSS' ? 'text-red-700' : 'text-slate-500';
                                            const evTone = leg.fwEv == null ? 'text-slate-400' : leg.fwEv > 0 ? 'text-emerald-700' : 'text-red-700';
                                            return (
                                              <tr key={`${leg.dateIso}:${leg.fixtureId}:${leg.marketLabel}`} className="border-t border-slate-100 align-top">
                                                <td className={`px-3 py-2 font-semibold ${resTone}`}>{res}</td>
                                                <td className="px-3 py-2 text-slate-900">
                                                  <button type="button" onClick={() => void openMatch(leg)} className="text-left font-medium text-slate-900 hover:text-emerald-800 cursor-pointer">
                                                    {leg.homeTeam} <span className="text-slate-400">v</span> {leg.awayTeam}
                                                  </button>
                                                  <div className="text-xs text-slate-500">{leg.competition} - {leg.kickoffTime}</div>
                                                </td>
                                                <td className="px-3 py-2 text-slate-700">{leg.marketLabel}</td>
                                                <td className="px-3 py-2 text-right tabular-nums">{fmtOdds(leg.odds)}</td>
                                                <td className="px-3 py-2 text-slate-700">{leg.score ?? '-'}{leg.totalGoals != null ? <span className="text-xs text-slate-400"> ({leg.totalGoals} goals)</span> : null}</td>
                                                <td className="px-3 py-2 text-right tabular-nums text-slate-700">{leg.totalXg.toFixed(2)} <span className="text-xs text-slate-400">({leg.minXg.toFixed(2)})</span></td>
                                                <td className="px-3 py-2 text-xs text-slate-600">
                                                  <div className="font-medium">{friendlyFwStatus(leg.fwStatus)}</div>
                                                  <div className="text-slate-400">{leg.fwReasons.length ? friendlyReason(leg.fwReasons[0]) : (leg.fwConfidence !== '-' ? leg.fwConfidence : '')}</div>
                                                </td>
                                                <td className="px-3 py-2 text-right tabular-nums text-slate-700">{leg.fwEdge == null ? '-' : leg.fwEdge.toFixed(3)}</td>
                                                <td className={`px-3 py-2 text-right tabular-nums font-medium ${evTone}`}>{leg.fwEv == null ? '-' : leg.fwEv.toFixed(3)}</td>
                                              </tr>
                                            );
                                          })}
                                        </tbody>
                                      </table>
                                    </div>
                                  )}
                                </div>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}
