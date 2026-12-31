import { useEffect, useState } from 'react';
import { apiFetch } from '../../utils/api.ts';

type Point = { odds: number; capturedAt: string; bookmaker: string | null };

export function OddsMovementMini({ fixtureId, marketId, currentOdds, closingOdds }: { fixtureId: string; marketId: string; currentOdds?: number; closingOdds?: number | null; }) {
  const [points, setPoints] = useState<Point[] | null>(null);
  useEffect(() => {
    let cancelled = false;
    apiFetch<{ points: Point[] }>(`/api/fixtures/odds-movement?fixtureId=${encodeURIComponent(fixtureId)}&marketId=${encodeURIComponent(marketId)}`)
      .then((d) => { if (!cancelled) setPoints(Array.isArray(d.points) ? d.points : []); })
      .catch(() => { if (!cancelled) setPoints([]); });
    return () => { cancelled = true; };
  }, [fixtureId, marketId]);

  if (!points) return <p className="text-xs text-slate-500">Loading price movement…</p>;
  const series = [...points];
  // ensure current/closing are represented
  if (series.length === 0 && typeof currentOdds === 'number') {
    return <p className="text-xs text-slate-500">No price movement snapshots yet (snapshots are recorded when odds change).</p>;
  }
  const values = series.map(p => p.odds);
  if (typeof closingOdds === 'number' && closingOdds > 1) values.push(closingOdds);
  const min = Math.min(...values);
  const max = Math.max(...values);
  const range = Math.max(0.01, max - min);
  const w = 220; const h = 56; const pad = 6;
  const coords = series.map((p, i) => {
    const x = pad + (i * (w - pad * 2)) / Math.max(1, series.length - 1);
    const y = pad + ((max - p.odds) / range) * (h - pad * 2);
    return { x, y, p };
  });
  const line = coords.map(c => `${c.x},${c.y}`).join(' ');
  const first = series[0]?.odds;
  const last = series[series.length - 1]?.odds;
  const delta = (first && last) ? ((last - first) / first) * 100 : null;

  return (
    <div className="rounded-lg border border-slate-200 bg-white p-3">
      <div className="flex items-center justify-between gap-2">
        <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Odds movement</p>
        {delta !== null && (
          <span className={`text-xs font-semibold ${delta < -0.5 ? 'text-emerald-700' : delta > 0.5 ? 'text-red-600' : 'text-slate-600'}`}>
            {delta > 0 ? '+' : ''}{delta.toFixed(1)}% from first seen
          </span>
        )}
      </div>
      <svg viewBox={`0 0 ${w} ${h}`} className="mt-2 h-14 w-full" role="img" aria-label="Odds movement chart">
        <polyline points={line} fill="none" stroke="#0f766e" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />
        {coords.map((c, i) => <circle key={i} cx={c.x} cy={c.y} r="2.5" fill="#0f766e" />)}
      </svg>
      <div className="mt-1 flex items-center justify-between text-[11px] text-slate-500 font-mono tabular-nums">
        <span>Open {first?.toFixed(2) ?? '—'}</span>
        {typeof closingOdds === 'number' && closingOdds > 1 ? <span>Close {closingOdds.toFixed(2)}</span> : <span>Now {last?.toFixed(2) ?? '—'}</span>}
      </div>
      <p className="mt-1 text-[11px] text-slate-500">Snapshots recorded when the price changes. {series.length} point{series.length === 1 ? '' : 's'}.</p>
    </div>
  );
}
