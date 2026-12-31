import { TrendingDown, TrendingUp, Wallet, Target, Percent, Scale } from 'lucide-react';
import type { PickAnalyticsResponse } from '../../types/analytics.ts';
import type { LedgerSummary } from '../../types/ledger.ts';
import { fmtCount, fmtFixed, fmtPercent, fmtSignedPercent, fmtUnits } from '../../utils/format.ts';
import { pnlTone } from '../../utils/uiTone.ts';
import { CumulativePnlSection } from './CumulativePnlSection.tsx';

interface PerformanceDashboardViewProps {
  data: PickAnalyticsResponse | null;
  ledger: LedgerSummary | null;
  strategyName: string;
}

function Kpi({
  label,
  value,
  detail,
  tone = 'text-slate-900',
}: {
  label: string;
  value: string;
  detail?: string;
  tone?: string;
}) {
  return (
    <div className="rounded-xl border border-slate-200 bg-white px-4 py-3">
      <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">{label}</p>
      <p className={`mt-1 font-mono text-2xl font-bold tabular-nums ${tone}`}>{value}</p>
      {detail && <p className="mt-1 text-xs text-slate-500">{detail}</p>}
    </div>
  );
}

function clvTone(v: number | null): string {
  if (v === null) return 'text-slate-900';
  if (v > 0) return 'text-emerald-700';
  if (v < 0) return 'text-red-600';
  return 'text-slate-900';
}

function clvLabel(v: number | null): string {
  if (v === null) return 'No closing data yet';
  if (v > 0) return 'Beating the closing line on average';
  if (v < 0) return 'Losing to the closing line on average';
  return 'Matching the closing line on average';
}

export function PerformanceDashboardView({
  data,
  ledger,
  strategyName,
}: PerformanceDashboardViewProps) {
  const decided = ledger?.decided ?? 0;
  const roi = ledger?.roi ?? null;
  const net = ledger?.netPnl ?? 0;
  const hitRate = ledger?.hitRate ?? null;
  const avgClv = ledger?.avgClv ?? null;
  const be = ledger?.breakEvenHitRate ?? null;

  const topVariant = ledger?.byVariant
    ?.filter((v) => v.decided >= 10 && v.roi !== null)
    .sort((a, b) => (b.roi ?? 0) - (a.roi ?? 0))[0] ?? null;
  const worstVariant = ledger?.byVariant
    ?.filter((v) => v.decided >= 10 && v.roi !== null)
    .sort((a, b) => (a.roi ?? 0) - (b.roi ?? 0))[0] ?? null;

  return (
    <div className="space-y-6">
      <section className="rounded-xl border border-emerald-200 bg-emerald-50/50 px-4 py-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <p className="text-xs font-bold uppercase tracking-wide text-emerald-800">My performance</p>
            <h2 className="mt-1 text-lg font-bold text-slate-900">How the model is actually performing</h2>
            <p className="mt-1 text-sm text-slate-700 max-w-2xl">
              Real settled results from the shadow ledger (flat 1u stake). ROI and CLV are shown together: profit tells you what happened, CLV tells you whether you were beating the price.
            </p>
          </div>
          <div className="rounded-lg border border-emerald-200 bg-white px-3 py-2 text-sm">
            <span className="text-slate-500">Strategy: </span>
            <span className="font-semibold text-slate-900">{strategyName}</span>
          </div>
        </div>
      </section>

      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Kpi
          label="Net P&L (units)"
          value={decided > 0 ? fmtUnits(net) : '—'}
          detail={decided > 0 ? `Settled stake ${fmtFixed(ledger?.settledStake ?? 0, 2)}u` : 'No settled tickets yet'}
          tone={decided > 0 ? pnlTone(net) : 'text-slate-900'}
        />
        <Kpi
          label="ROI"
          value={roi === null ? '—' : fmtSignedPercent(roi, 1)}
          detail={decided > 0 ? `${fmtCount(decided)} decided tickets` : 'No settled tickets yet'}
          tone={roi === null ? 'text-slate-900' : pnlTone(roi)}
        />
        <Kpi
          label="Hit rate"
          value={hitRate === null ? '—' : fmtPercent(hitRate, 1)}
          detail={be === null ? 'Break-even unavailable' : `Break-even ${fmtPercent(be, 1)}`}
          tone={hitRate !== null && be !== null ? (hitRate >= be ? 'text-emerald-700' : 'text-amber-700') : 'text-slate-900'}
        />
        <Kpi
          label="Avg CLV"
          value={avgClv === null ? '—' : fmtSignedPercent(avgClv, 1)}
          detail={clvLabel(avgClv)}
          tone={clvTone(avgClv)}
        />
      </div>

      {topVariant && worstVariant && topVariant.key !== worstVariant.key && (
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="rounded-xl border border-slate-200 bg-white px-4 py-3">
            <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Strongest variant (sampled)</p>
            <p className="mt-1 text-sm font-semibold text-slate-900">{topVariant.label}</p>
            <p className={`font-mono text-sm tabular-nums ${pnlTone(topVariant.roi ?? 0)}`}>
              ROI {fmtSignedPercent(topVariant.roi ?? 0, 1)} · {fmtCount(topVariant.decided)} decided
            </p>
          </div>
          <div className="rounded-xl border border-slate-200 bg-white px-4 py-3">
            <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Weakest variant (sampled)</p>
            <p className="mt-1 text-sm font-semibold text-slate-900">{worstVariant.label}</p>
            <p className={`font-mono text-sm tabular-nums ${pnlTone(worstVariant.roi ?? 0)}`}>
              ROI {fmtSignedPercent(worstVariant.roi ?? 0, 1)} · {fmtCount(worstVariant.decided)} decided
            </p>
          </div>
        </div>
      )}

      {data && data.daily.length > 0 ? (
        <CumulativePnlSection days={data.daily} />
      ) : (
        <div className="rounded-xl border border-dashed border-slate-200 bg-slate-50/60 px-4 py-6 text-sm text-slate-600">
          Profit curve will appear after settled matchdays are archived.
        </div>
      )}

      <div className="grid gap-4 xl:grid-cols-2">
        <BreakdownTable
          title="By strategy / variant"
          rows={(ledger?.byVariant ?? []).map((r) => ({
            key: r.key,
            label: r.label,
            decided: r.decided,
            hitRate: r.hitRate,
            roi: r.roi,
            netPnl: r.netPnl,
            avgClv: r.avgClv,
          }))}
          empty="No variant breakdown yet."
        />
        <BreakdownTable
          title="By leg count"
          rows={(ledger?.byLegCount ?? []).map((r) => ({
            key: r.key,
            label: r.label,
            decided: r.decided,
            hitRate: r.hitRate,
            roi: r.roi,
            netPnl: r.netPnl,
            avgClv: r.avgClv,
          }))}
          empty="No leg-count breakdown yet."
        />
      </div>

      <p className="text-xs text-slate-500">
        CLV (closing line value) compares the price you took to the last pre-kickoff closing price. Positive CLV means you beat the market; over a large sample it is a stronger signal than short-term ROI.
      </p>
    </div>
  );
}

function BreakdownTable({
  title,
  rows,
  empty,
}: {
  title: string;
  rows: Array<{ key: string; label: string; decided: number; hitRate: number | null; roi: number | null; netPnl: number; avgClv: number | null }>;
  empty: string;
}) {
  return (
    <section className="rounded-xl border border-slate-200 bg-white overflow-hidden">
      <div className="border-b border-slate-200 px-4 py-3">
        <h3 className="text-sm font-bold text-slate-900">{title}</h3>
      </div>
      {rows.length === 0 ? (
        <p className="px-4 py-5 text-sm text-slate-500">{empty}</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="min-w-full text-sm">
            <thead className="bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
              <tr>
                <th className="px-3 py-2 text-left font-semibold">Segment</th>
                <th className="px-3 py-2 text-right font-semibold">Decided</th>
                <th className="px-3 py-2 text-right font-semibold">Hit rate</th>
                <th className="px-3 py-2 text-right font-semibold">ROI</th>
                <th className="px-3 py-2 text-right font-semibold">Net P&amp;L</th>
                <th className="px-3 py-2 text-right font-semibold">Avg CLV</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {rows.map((r) => (
                <tr key={r.key}>
                  <td className="px-3 py-2 font-medium text-slate-800">{r.label}</td>
                  <td className="px-3 py-2 text-right font-mono tabular-nums text-slate-700">{fmtCount(r.decided)}</td>
                  <td className="px-3 py-2 text-right font-mono tabular-nums text-slate-700">{r.hitRate === null ? '—' : fmtPercent(r.hitRate, 1)}</td>
                  <td className={`px-3 py-2 text-right font-mono tabular-nums font-semibold ${r.roi === null ? 'text-slate-500' : pnlTone(r.roi)}`}>{r.roi === null ? '—' : fmtSignedPercent(r.roi, 1)}</td>
                  <td className={`px-3 py-2 text-right font-mono tabular-nums ${pnlTone(r.netPnl)}`}>{fmtUnits(r.netPnl)}</td>
                  <td className={`px-3 py-2 text-right font-mono tabular-nums ${r.avgClv === null ? 'text-slate-400' : r.avgClv > 0 ? 'text-emerald-700' : r.avgClv < 0 ? 'text-red-600' : 'text-slate-700'}`}>{r.avgClv === null ? '—' : fmtSignedPercent(r.avgClv, 1)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
