import { useEffect, useState } from 'react';
import { apiFetch } from '../utils/api.ts';

type LedgerSummary = {
  window: { from: string | null; to: string | null; days: number; strategy: string; bestOddsOnly: boolean };
  totals: { legs: number; wins: number; losses: number; pushes: number; voids: number; pending: number; unitsStaked: number; unitsReturned: number; profitUnits: number; roi: number | null; hitRate: number | null; avgClvPct: number | null };
  byConfidence: Array<{ confidence: string; legs: number; settled: number; profitUnits: number; roi: number | null; hitRate: number | null; avgClvPct: number | null }>;
};

function pct(v: number | null) { return v === null ? '—' : `${(v * 100).toFixed(1)}%`; }
function n(v: number | null, d=2) { return v === null ? '—' : v.toFixed(d); }

export function PublicTrackRecord() {
  const [data, setData] = useState<LedgerSummary | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    apiFetch<LedgerSummary>('/api/ledger/summary?days=120&strategy=balanced&bestOddsOnly=true')
      .then(setData).catch((e) => setErr(e instanceof Error ? e.message : 'Failed to load'));
  }, []);
  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 p-6">
      <div className="mx-auto max-w-4xl space-y-4">
        <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
          <p className="text-xs font-bold uppercase tracking-wide text-emerald-800">QwantEj</p>
          <h1 className="mt-2 text-2xl font-bold">Public track record</h1>
          <p className="mt-1 text-sm text-slate-600">Settled ledger results (flat 1u per settled leg). Transparent, not a guarantee of future results.</p>
          {err && <p className="mt-4 text-sm text-red-700">{err}</p>}
          {!data && !err && <p className="mt-4 text-sm text-slate-500">Loading…</p>}
          {data && (
            <>
              <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
                <div className="rounded-lg bg-slate-50 p-3"><p className="text-xs text-slate-500">ROI</p><p className={`text-xl font-bold ${(data.totals.roi ?? 0) >= 0 ? 'text-emerald-700' : 'text-red-700'}`}>{pct(data.totals.roi)}</p></div>
                <div className="rounded-lg bg-slate-50 p-3"><p className="text-xs text-slate-500">Hit rate</p><p className="text-xl font-bold text-slate-900">{pct(data.totals.hitRate)}</p></div>
                <div className="rounded-lg bg-slate-50 p-3"><p className="text-xs text-slate-500">Avg CLV</p><p className={`text-xl font-bold ${(data.totals.avgClvPct ?? 0) >= 0 ? 'text-emerald-700' : 'text-red-700'}`}>{data.totals.avgClvPct === null ? '—' : `${data.totals.avgClvPct > 0 ? '+' : ''}${data.totals.avgClvPct.toFixed(2)}%`}</p></div>
                <div className="rounded-lg bg-slate-50 p-3"><p className="text-xs text-slate-500">Settled legs</p><p className="text-xl font-bold text-slate-900">{data.totals.legs - data.totals.pending}</p><p className="text-[11px] text-slate-500">{data.totals.wins}W / {data.totals.losses}L / {data.totals.pushes}P</p></div>
              </div>
              <p className="mt-3 text-xs text-slate-500">Window: last {data.window.days} days · {data.window.from ?? '—'} to {data.window.to ?? '—'} · strategy {data.window.strategy}. CLV compares taken price to closing price.</p>
              <div className="mt-4 overflow-x-auto">
                <table className="min-w-full text-sm">
                  <thead><tr className="border-b border-slate-200 text-left text-xs uppercase tracking-wide text-slate-500"><th className="py-2 pr-3">Confidence</th><th className="py-2 pr-3 text-right">Settled</th><th className="py-2 pr-3 text-right">Hit rate</th><th className="py-2 pr-3 text-right">ROI</th><th className="py-2 text-right">Avg CLV</th></tr></thead>
                  <tbody>{data.byConfidence.map(r => (
                    <tr key={r.confidence} className="border-b border-slate-100"><td className="py-2 pr-3 font-medium text-slate-800">{r.confidence}</td><td className="py-2 pr-3 text-right font-mono tabular-nums">{r.settled}</td><td className="py-2 pr-3 text-right font-mono tabular-nums">{pct(r.hitRate)}</td><td className={`py-2 pr-3 text-right font-mono tabular-nums ${(r.roi ?? 0) >= 0 ? 'text-emerald-700' : 'text-red-700'}`}>{pct(r.roi)}</td><td className={`py-2 text-right font-mono tabular-nums ${(r.avgClvPct ?? 0) >= 0 ? 'text-emerald-700' : 'text-red-700'}`}>{r.avgClvPct === null ? '—' : `${r.avgClvPct > 0 ? '+' : ''}${r.avgClvPct.toFixed(2)}%`}</td></tr>
                  ))}</tbody>
                </table>
              </div>
            </>
          )}
        </div>
        <p className="text-xs text-slate-500">18+ only. Past results do not guarantee future performance. Bet responsibly.</p>
      </div>
    </div>
  );
}
