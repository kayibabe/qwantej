import { useCallback, useEffect, useMemo, useState } from 'react';
import type { SettlementStatus } from '../../types/fixtures.ts';
import type {
  FamilyPromotionReadiness,
  PromotionReadiness,
  ResearchAgentAssessment,
  ResearchAgentName as AgentName,
  ResearchCandidate,
  ResearchPreregistration,
  ResearchPromotionDecision,
  ResearchReviewResponse,
  ResearchVerdict,
  RulebookResearchReport,
  ShadowSummary,
  SurfaceTruth,
} from '../../types/rulebookResearch.ts';
import { apiFetch } from '../../utils/api.ts';
import {
  fmtCount,
  fmtOdds,
  fmtPercent,
  fmtSignedPercent,
  fmtUnits,
} from '../../utils/format.ts';
import { pnlTone } from '../../utils/uiTone.ts';
import { MarketLabelText } from '../ui/MarketLabel.tsx';
import { InlineLoading } from '../ui/States.tsx';

interface Props {
  selectedDate?: string;
}

function todayIsoLocal(): string {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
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
  return (
    <span className={`rounded border px-1.5 py-0.5 text-[11px] font-semibold uppercase ${STATUS_STYLES[status]}`}>
      {status}
    </span>
  );
}

const VERDICT_STYLES: Record<ResearchVerdict, string> = {
  approve: 'border-emerald-300 bg-emerald-50 text-emerald-800',
  watch: 'border-amber-300 bg-amber-50 text-amber-800',
  veto: 'border-red-300 bg-red-50 text-red-700',
};

function VerdictBadge({ verdict }: { verdict: ResearchVerdict }) {
  return (
    <span className={`inline-flex rounded-full border px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide ${VERDICT_STYLES[verdict]}`}>
      {verdict}
    </span>
  );
}

const AGENT_STYLES: Record<ResearchAgentAssessment['status'], string> = {
  pass: 'bg-emerald-50 text-emerald-800 border-emerald-200',
  warn: 'bg-amber-50 text-amber-800 border-amber-200',
  fail: 'bg-red-50 text-red-700 border-red-200',
};

function AgentStatusCell({
  value,
  tone,
}: {
  value: number;
  tone: ResearchAgentAssessment['status'];
}) {
  const toneClass = AGENT_STYLES[tone];
  return (
    <span
      className={`inline-flex min-w-7 justify-center rounded border px-1.5 py-0.5 text-[11px] font-semibold tabular-nums ${toneClass}`}
    >
      {value}
    </span>
  );
}

function SurfaceCard({ surface }: { surface: SurfaceTruth }) {
  const tone =
    surface.verdict === 'positive'
      ? 'border-emerald-300 bg-emerald-50/60'
      : surface.verdict === 'negative'
        ? 'border-red-200 bg-red-50/40'
        : 'border-slate-200 bg-slate-50';
  return (
    <section aria-label={`Profit truth: ${surface.label}`} className={`rounded-xl border p-4 ${tone}`}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">Profit truth · flat 1u</p>
          <h3 className="mt-0.5 text-sm font-bold text-slate-900">{surface.label}</h3>
        </div>
        <span className={`rounded-full border px-2 py-0.5 text-[11px] font-semibold ${
          surface.verdict === 'positive'
            ? 'border-emerald-300 bg-white text-emerald-800'
            : surface.verdict === 'negative'
              ? 'border-red-300 bg-white text-red-700'
              : 'border-slate-200 bg-white text-slate-600'
        }`}>
          {surface.verdict === 'positive' ? 'ROI positive' : surface.verdict === 'negative' ? 'Below break-even' : 'No sample'}
        </span>
      </div>
      <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
        <div>
          <p className="text-[11px] text-slate-500">Settled</p>
          <p className="text-sm font-semibold tabular-nums text-slate-900">
            {fmtCount(surface.settled)}{' '}
            <span className="text-xs font-normal text-slate-500">
              ({fmtCount(surface.pending)} pending{surface.voids > 0 ? ` · ${fmtCount(surface.voids)} void` : ''})
            </span>
          </p>
        </div>
        <div>
          <p className="text-[11px] text-slate-500">Hit rate</p>
          <p className="text-sm font-semibold tabular-nums text-slate-900">{fmtPercent(surface.hitRate, 1)}</p>
        </div>
        <div>
          <p className="text-[11px] text-slate-500">Break-even</p>
          <p className="text-sm font-semibold tabular-nums text-slate-900">{fmtPercent(surface.breakEvenHitRate, 1)}</p>
        </div>
        <div>
          <p className="text-[11px] text-slate-500">Hit vs break-even</p>
          <p className={`text-sm font-semibold tabular-nums ${pnlTone(surface.edgeGapPts)}`}>
            {surface.edgeGapPts === null ? '—' : `${surface.edgeGapPts > 0 ? '+' : ''}${surface.edgeGapPts.toFixed(1)}pp`}
          </p>
        </div>
        <div>
          <p className="text-[11px] text-slate-500">Avg odds</p>
          <p className="text-sm font-semibold tabular-nums text-slate-900">{fmtOdds(surface.avgOdds)}</p>
        </div>
        <div>
          <p className="text-[11px] text-slate-500">ROI</p>
          <p className={`text-sm font-bold tabular-nums ${pnlTone(surface.roi)}`}>{fmtSignedPercent(surface.roi, 1)}</p>
        </div>
        <div>
          <p className="text-[11px] text-slate-500">P&amp;L</p>
          <p className={`text-sm font-semibold tabular-nums ${pnlTone(surface.pnl)}`}>{fmtUnits(surface.pnl)}</p>
        </div>
        <div>
          <p className="text-[11px] text-slate-500">W-L</p>
          <p className="text-sm font-semibold tabular-nums text-slate-900">{surface.wins}W-{surface.losses}L</p>
        </div>
        <div>
          <p className="text-[11px] text-slate-500">Avg CLV</p>
          <p className={`text-sm font-semibold tabular-nums ${pnlTone(surface.avgClvPct)}`}>
            {surface.clvSamples > 0 ? fmtSignedPercent(surface.avgClvPct, 2) : '—'}
            {surface.clvSamples > 0 ? (
              <span className="ml-1 text-[11px] font-normal text-slate-500">({surface.clvSamples})</span>
            ) : null}
          </p>
        </div>
        <div>
          <p className="text-[11px] text-slate-500">ROI 95% CI</p>
          <p className="text-sm font-semibold tabular-nums text-slate-900">
            {surface.roiCi95
              ? `${fmtSignedPercent(surface.roiCi95.lowPct, 1)} to ${fmtSignedPercent(surface.roiCi95.highPct, 1)}`
              : '—'}
          </p>
        </div>
      </div>
      {surface.verdict === 'negative' && (
        <p className="mt-3 rounded-lg border border-red-200 bg-white/70 px-2.5 py-1.5 text-[11px] text-red-800">
          Hit rate is {surface.edgeGapPts !== null ? `${Math.abs(surface.edgeGapPts).toFixed(1)}pp below` : 'below'} the break-even the average price demands. A high hit rate alone is not profit.
        </p>
      )}
    </section>
  );
}

function PickCardShell({ candidate, children }: { candidate: ResearchCandidate; children?: React.ReactNode }) {
  const border =
    candidate.verdict === 'approve'
      ? 'border-emerald-300 bg-emerald-50/40'
      : candidate.verdict === 'veto'
        ? 'border-red-200 bg-red-50/30'
        : 'border-amber-200 bg-amber-50/30';
  return (
    <div className={`rounded-lg border px-3 py-2.5 text-left ${border}`}>
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="truncate text-[11px] font-semibold uppercase tracking-wide text-slate-500">{candidate.competition}</p>
          <p className="mt-0.5 truncate text-sm font-semibold text-slate-900">
            {candidate.homeTeam} <span className="text-slate-400">vs</span> {candidate.awayTeam}
          </p>
        </div>
        <div className="flex shrink-0 flex-col items-end gap-1">
          <span className="rounded border border-slate-200 bg-white px-1.5 py-0.5 text-sm font-bold tabular-nums text-slate-800">{fmtOdds(candidate.odds)}</span>
          <div className="flex items-center gap-1">
            <VerdictBadge verdict={candidate.verdict} />
            {candidate.kickoffTime ? (
              <span className="rounded bg-white/80 px-1.5 py-0.5 text-[11px] font-semibold tabular-nums text-slate-600">{candidate.kickoffTime}</span>
            ) : null}
          </div>
        </div>
      </div>
      {children}
    </div>
  );
}

function CandidateMetrics({ candidate }: { candidate: ResearchCandidate }) {
  return (
    <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-600">
      <span className="font-medium text-slate-800">
        <MarketLabelText label={candidate.selectionLabel} marketType={candidate.marketType} />
      </span>
      {candidate.sources.length > 0 && (
        <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold text-slate-600">
          {candidate.sources.join(' + ')}
        </span>
      )}
      {candidate.marketFamily ? <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-slate-500">{candidate.marketFamily}</span> : null}
      {candidate.histHit !== null ? <span>hist {fmtPercent(candidate.histHit, 1)}</span> : null}
      {candidate.breakEvenHitRate !== null ? <span>BE {fmtPercent(candidate.breakEvenHitRate, 1)}</span> : null}
      {candidate.edgePts !== null ? (
        <span className={pnlTone(candidate.edgePts)}>
          edge {candidate.edgePts > 0 ? '+' : ''}{candidate.edgePts.toFixed(1)}pp
        </span>
      ) : null}
      {candidate.histRoi !== null ? <span className={pnlTone(candidate.histRoi)}>rule ROI {fmtSignedPercent(candidate.histRoi, 1)}</span> : null}
      {candidate.totalXg !== null ? <span>xG {candidate.totalXg.toFixed(2)}</span> : null}
      {candidate.minXg !== null ? <span>min {candidate.minXg.toFixed(2)}</span> : null}
      {candidate.fwStatus && candidate.fwStatus !== 'NO_DECISION' ? (
        <span>
          fw {candidate.fwStatus}
          {candidate.fwEdge !== null ? ` · edge ${(candidate.fwEdge * 100).toFixed(1)}pp` : ''}
          {candidate.fwEv !== null ? ` · EV ${(candidate.fwEv * 100).toFixed(1)}%` : ''}
        </span>
      ) : null}
      {candidate.bestAvailableOdds !== null && candidate.priceShoppingPct !== null ? (
        <span className={candidate.priceShoppingPct > 0 ? 'font-semibold text-amber-800' : 'text-slate-500'}>
          best {fmtOdds(candidate.bestAvailableOdds)}
          {candidate.bestAvailableBookmaker ? ` (${candidate.bestAvailableBookmaker})` : ''}
          {candidate.priceShoppingPct > 0 ? ` · gap +${candidate.priceShoppingPct.toFixed(1)}%` : ' · at best'}
        </span>
      ) : null}
      {candidate.closingOdds !== null ? (
        <span className={pnlTone(candidate.clvPct)}>
          close {fmtOdds(candidate.closingOdds)}
          {candidate.clvPct !== null ? ` · CLV ${candidate.clvPct > 0 ? '+' : ''}${candidate.clvPct.toFixed(2)}%` : ''}
        </span>
      ) : null}
      {candidate.score ? <span className="font-semibold text-slate-700">FT {candidate.score}</span> : null}
      {statusBadge(candidate.status)}
    </div>
  );
}

function AgentReasons({ candidate }: { candidate: ResearchCandidate }) {
  const failReasons = candidate.vetoReasons.slice(0, 2);
  const warnReasons = candidate.warnings.slice(0, 2);
  if (failReasons.length === 0 && warnReasons.length === 0) return null;
  return (
    <div className="mt-2 space-y-1 border-t border-slate-200/70 pt-1.5 text-[11px]">
      {failReasons.map((reason, idx) => (
        <p key={`fail-${idx}`} className="text-red-700">
          <span className="font-semibold">Veto:</span> {reason}
        </p>
      ))}
      {warnReasons.map((reason, idx) => (
        <p key={`warn-${idx}`} className="text-amber-800">
          <span className="font-semibold">Warn:</span> {reason}
        </p>
      ))}
      {candidate.vetoReasons.length > failReasons.length ? (
        <p className="text-red-700">+{candidate.vetoReasons.length - failReasons.length} more veto reason(s)</p>
      ) : null}
    </div>
  );
}

function MonitorTable({
  title,
  days,
}: {
  title: string;
  days: Array<{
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
  }>;
}) {
  const rows = days
    .filter((day) => day.settled > 0)
    .slice()
    .sort((a, b) => b.dateIso.localeCompare(a.dateIso))
    .slice(0, 12);
  return (
    <div className="overflow-x-auto rounded-xl border border-slate-200">
      <div className="flex items-center justify-between gap-2 border-b border-slate-200 bg-slate-50 px-3 py-2">
        <h3 className="text-xs font-bold uppercase tracking-wide text-slate-600">{title}</h3>
        <span className="text-[11px] text-slate-500">Recent settled days</span>
      </div>
      <table className="min-w-full text-left text-xs">
        <thead className="bg-white text-[11px] uppercase tracking-wide text-slate-500">
          <tr>
            <th className="px-3 py-1.5">Date</th>
            <th className="px-3 py-1.5 text-right">Settled</th>
            <th className="px-3 py-1.5 text-right">Hit</th>
            <th className="px-3 py-1.5 text-right">Avg odds</th>
            <th className="px-3 py-1.5 text-right">BE</th>
            <th className="px-3 py-1.5 text-right">Gap</th>
            <th className="px-3 py-1.5 text-right">ROI</th>
            <th className="px-3 py-1.5 text-right">P&amp;L</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100">
          {rows.length === 0 ? (
            <tr>
              <td colSpan={8} className="px-3 py-4 text-center text-slate-500">No settled days in the archive yet.</td>
            </tr>
          ) : rows.map((day) => {
            const be = day.avgOdds && day.avgOdds > 1 ? (1 / day.avgOdds) * 100 : null;
            const gap = day.hitRate !== null && be !== null ? day.hitRate - be : null;
            return (
              <tr key={day.dateIso}>
                <td className="px-3 py-1.5 font-mono text-slate-700">{day.dateIso}</td>
                <td className="px-3 py-1.5 text-right tabular-nums text-slate-700">{day.settled}</td>
                <td className="px-3 py-1.5 text-right tabular-nums text-slate-900">{fmtPercent(day.hitRate, 1)}</td>
                <td className="px-3 py-1.5 text-right tabular-nums text-slate-700">{fmtOdds(day.avgOdds)}</td>
                <td className="px-3 py-1.5 text-right tabular-nums text-slate-500">{fmtPercent(be, 1)}</td>
                <td className={`px-3 py-1.5 text-right tabular-nums font-semibold ${pnlTone(gap)}`}>
                  {gap === null ? '—' : `${gap > 0 ? '+' : ''}${gap.toFixed(1)}pp`}
                </td>
                <td className={`px-3 py-1.5 text-right tabular-nums font-semibold ${pnlTone(day.roi)}`}>{fmtSignedPercent(day.roi, 1)}</td>
                <td className={`px-3 py-1.5 text-right tabular-nums ${pnlTone(day.pnl)}`}>{fmtUnits(day.pnl)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function ShadowBucketRow({ label, surface }: { label: string; surface: SurfaceTruth }) {
  return (
    <tr>
      <td className="px-3 py-1.5 font-semibold text-slate-800">{label}</td>
      <td className="px-3 py-1.5 text-right tabular-nums text-slate-700">{surface.settled}</td>
      <td className="px-3 py-1.5 text-right tabular-nums text-slate-700">{surface.wins}W-{surface.losses}L</td>
      <td className="px-3 py-1.5 text-right tabular-nums text-slate-900">{fmtPercent(surface.hitRate, 1)}</td>
      <td className="px-3 py-1.5 text-right tabular-nums text-slate-500">{fmtPercent(surface.breakEvenHitRate, 1)}</td>
      <td className={`px-3 py-1.5 text-right tabular-nums font-semibold ${pnlTone(surface.edgeGapPts)}`}>
        {surface.edgeGapPts === null ? '—' : `${surface.edgeGapPts > 0 ? '+' : ''}${surface.edgeGapPts.toFixed(1)}pp`}
      </td>
      <td className={`px-3 py-1.5 text-right tabular-nums font-semibold ${pnlTone(surface.roi)}`}>{fmtSignedPercent(surface.roi, 1)}</td>
      <td className="px-3 py-1.5 text-right tabular-nums text-slate-600">
        {surface.roiCi95
          ? `${surface.roiCi95.lowPct > 0 ? '+' : ''}${surface.roiCi95.lowPct.toFixed(1)} to ${surface.roiCi95.highPct > 0 ? '+' : ''}${surface.roiCi95.highPct.toFixed(1)}`
          : '—'}
      </td>
      <td className={`px-3 py-1.5 text-right tabular-nums ${pnlTone(surface.avgClvPct)}`}>
        {surface.clvSamples > 0 ? `${fmtSignedPercent(surface.avgClvPct, 2)} (${surface.clvSamples})` : '—'}
      </td>
      <td className={`px-3 py-1.5 text-right tabular-nums ${pnlTone(surface.pnl)}`}>{fmtUnits(surface.pnl)}</td>
      <td className="px-3 py-1.5 text-right tabular-nums text-slate-500">{surface.pending}</td>
    </tr>
  );
}

function ShadowLedgerPanel({ shadow, promotion }: { shadow: ShadowSummary; promotion: PromotionReadiness }) {
  return (
    <section aria-label="Shadow ledger and promotion readiness" className="rounded-xl border border-slate-200 bg-white p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">Forward monitoring</p>
          <h2 className="text-sm font-bold text-slate-900">Shadow ledger &amp; promotion readiness</h2>
          <p className="mt-1 text-xs text-slate-500">
            Snapshots saved by admin action · {fmtCount(shadow.snapshotCount)} dates · latest{' '}
            {shadow.latestRecordedAt ? new Date(shadow.latestRecordedAt).toLocaleString() : '—'}
          </p>
        </div>
        <span className={`rounded-full border px-2.5 py-1 text-[11px] font-bold ${
          promotion.ready
            ? 'border-emerald-300 bg-emerald-50 text-emerald-800'
            : 'border-amber-300 bg-amber-50 text-amber-800'
        }`}>
          {promotion.ready ? 'Eligible for manual review' : 'Not ready for promotion'}
        </span>
      </div>

      <p className="mt-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-700">{promotion.summary}</p>

      <div className="mt-3 overflow-x-auto rounded-xl border border-slate-200">
        <table className="min-w-full text-left text-xs">
          <thead className="bg-slate-50 text-[11px] uppercase tracking-wide text-slate-500">
            <tr>
              <th className="px-3 py-1.5">Shadow bucket</th>
              <th className="px-3 py-1.5 text-right">Settled</th>
              <th className="px-3 py-1.5 text-right">W-L</th>
              <th className="px-3 py-1.5 text-right">Hit</th>
              <th className="px-3 py-1.5 text-right">BE</th>
              <th className="px-3 py-1.5 text-right">Gap</th>
              <th className="px-3 py-1.5 text-right">ROI</th>
              <th className="px-3 py-1.5 text-right">ROI 95% CI</th>
              <th className="px-3 py-1.5 text-right">CLV</th>
              <th className="px-3 py-1.5 text-right">P&amp;L</th>
              <th className="px-3 py-1.5 text-right">Pending</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            <ShadowBucketRow label="Approved (shadow model)" surface={shadow.buckets.approve} />
            <ShadowBucketRow label="Watch" surface={shadow.buckets.watch} />
            <ShadowBucketRow label="Vetoed" surface={shadow.buckets.veto} />
            <ShadowBucketRow label="All baseline candidates" surface={shadow.buckets.all} />
          </tbody>
        </table>
      </div>

      <div className="mt-3 grid gap-2 sm:grid-cols-3">
        <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2">
          <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">Price shopping</p>
          <p className="mt-0.5 text-sm font-semibold tabular-nums text-slate-900">
            {shadow.priceShopping.samples > 0
              ? `${shadow.priceShopping.avgGapPct?.toFixed(2) ?? '0.00'}% avg gap`
              : 'No price samples'}
          </p>
          <p className="text-[11px] text-slate-500">
            {shadow.priceShopping.samples > 0
              ? `${shadow.priceShopping.samples} quotes · ${shadow.priceShopping.atBestPct?.toFixed(1) ?? '—'}% captured at best available`
              : 'Best-available comparison appears once quotes are captured.'}
          </p>
        </div>
        <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2">
          <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">Primary metric</p>
          <p className="mt-0.5 text-xs font-semibold text-slate-900">{promotion.criteria.primaryMetric}</p>
          <p className="text-[11px] text-slate-500">
            Per-family 95% day-cluster bootstrap lower bound · capture {promotion.criteria.minSnapshotDates} days.
          </p>
        </div>
        <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2">
          <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">Market families</p>
          <p className="mt-0.5 text-xs font-semibold text-slate-900">
            {promotion.families.filter((item) => item.ready).length}/{promotion.families.length} families passing
          </p>
          <p className="text-[11px] text-slate-500">Each active family must clear its own settled, ROI, edge, CI and CLV bars.</p>
        </div>
      </div>

      <ul className="mt-3 space-y-1.5 text-xs">
        {promotion.checks.map((check) => (
          <li key={check.id} className="flex items-start gap-2">
            <span className={`mt-0.5 inline-flex w-16 shrink-0 justify-center rounded border px-1.5 py-0.5 text-[10px] font-bold uppercase ${
              check.status === 'pass'
                ? AGENT_STYLES.pass
                : check.status === 'fail'
                  ? AGENT_STYLES.fail
                  : AGENT_STYLES.warn
            }`}>
              {check.status}
            </span>
            <span className="text-slate-700">
              <span className="font-semibold text-slate-900">{check.label}.</span> {check.detail}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

function CheckStatusPill({ status }: { status: 'pass' | 'pending' | 'fail' }) {
  const tone = status === 'pass' ? AGENT_STYLES.pass : status === 'fail' ? AGENT_STYLES.fail : AGENT_STYLES.warn;
  return (
    <span className={`inline-flex w-14 shrink-0 justify-center rounded border px-1.5 py-0.5 text-[10px] font-bold uppercase ${tone}`}>
      {status}
    </span>
  );
}

function FamilyReadinessCard({ family }: { family: FamilyPromotionReadiness }) {
  return (
    <div className={`rounded-xl border p-3 ${family.ready ? 'border-emerald-200 bg-emerald-50/40' : 'border-slate-200 bg-slate-50'}`}>
      <div className="flex items-start justify-between gap-2">
        <div>
          <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">Family threshold</p>
          <h3 className="text-sm font-bold text-slate-900">{family.label}</h3>
        </div>
        <span className={`rounded-full border px-2 py-0.5 text-[10px] font-bold uppercase ${
          family.ready
            ? 'border-emerald-300 bg-white text-emerald-800'
            : 'border-amber-300 bg-white text-amber-800'
        }`}>
          {family.ready ? 'Gates pass' : 'Not ready'}
        </span>
      </div>
      <p className="mt-1.5 text-xs text-slate-600">{family.summary}</p>
      <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-slate-600">
        <span>Approved settled <strong className="tabular-nums text-slate-900">{family.approve.settled}</strong>/{family.criteria.minSettled}</span>
        <span>ROI <strong className={pnlTone(family.approve.roi)}>{fmtSignedPercent(family.approve.roi, 1)}</strong> (min +{family.criteria.minRoiPct}%)</span>
        <span>CI low <strong className="tabular-nums text-slate-900">{family.approve.roiCi95 ? `${family.approve.roiCi95.lowPct.toFixed(1)}%` : '—'}</strong> (min {family.criteria.minRoiCiLowPct.toFixed(1)}%)</span>
        <span>CLV <strong className={pnlTone(family.approve.avgClvPct)}>{family.approve.clvSamples > 0 ? `${fmtSignedPercent(family.approve.avgClvPct, 2)} (${family.approve.clvSamples})` : '—'}</strong> (min {family.criteria.minClvSamples})</span>
      </div>
      <ul className="mt-2 space-y-1 border-t border-slate-200/70 pt-2 text-[11px]">
        {family.checks.map((check) => (
          <li key={check.id} className="flex items-start gap-2">
            <CheckStatusPill status={check.status} />
            <span className="text-slate-600">
              <span className="font-semibold text-slate-800">{check.label}.</span> {check.detail}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function FamilyReadinessPanel({ promotion }: { promotion: PromotionReadiness }) {
  return (
    <section aria-label="Market-family promotion thresholds" className="rounded-xl border border-slate-200 bg-white p-4">
      <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">Per-family promotion gates</p>
      <h2 className="text-sm font-bold text-slate-900">Market-family thresholds</h2>
      <p className="mt-1 text-xs text-slate-500">
        Each market family has its own pre-registered sample, ROI, edge-gap, bootstrap-CI and CLV thresholds.
        Only active families are required for overall promotion readiness.
      </p>
      <div className="mt-3 grid gap-3 lg:grid-cols-2">
        {promotion.families.map((family) => (
          <FamilyReadinessCard key={family.family} family={family} />
        ))}
      </div>
    </section>
  );
}

function PreregistrationPanel({ preregistration }: { preregistration: ResearchPreregistration }) {
  return (
    <section aria-label="Pre-registered promotion protocol" className="rounded-xl border border-slate-200 bg-white p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">Locked before forward snapshots</p>
          <h2 className="text-sm font-bold text-slate-900">Pre-registered primary metric &amp; sample rule</h2>
        </div>
        <span className="rounded-full border border-sky-300 bg-sky-50 px-2 py-0.5 text-[10px] font-bold uppercase text-sky-800">
          {preregistration.status}
        </span>
      </div>
      <div className="mt-2 grid gap-3 lg:grid-cols-2">
        <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs">
          <p className="font-semibold text-slate-900">Primary metric · {preregistration.primaryMetric.label}</p>
          <p className="mt-1 font-mono text-[11px] text-slate-600">{preregistration.primaryMetric.id}</p>
          <p className="mt-1 text-slate-600">{preregistration.primaryMetric.definition}</p>
          <p className="mt-1 text-slate-700"><span className="font-semibold">Rule:</span> {preregistration.primaryMetric.rule}</p>
        </div>
        <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs">
          <p className="font-semibold text-slate-900">Sample-size rule</p>
          <p className="mt-1 text-slate-600">{preregistration.sampleRule.note}</p>
          <p className="mt-1 text-[11px] text-slate-500">
            ID {preregistration.id} · locked {new Date(preregistration.lockedAt).toLocaleString()}
          </p>
          <p className="mt-1 text-slate-700"><span className="font-semibold">Change policy:</span> {preregistration.changePolicy}</p>
        </div>
      </div>
      <ul className="mt-2 list-disc space-y-0.5 pl-4 text-[11px] text-slate-600">
        {preregistration.secondaryGuardrails.map((guardrail, idx) => (
          <li key={idx}>{guardrail}</li>
        ))}
      </ul>
    </section>
  );
}

function AuditTrailPanel({ shadow }: { shadow: ShadowSummary }) {
  const audit = shadow.audit;
  return (
    <section aria-label="Append-only research audit trail" className="rounded-xl border border-slate-200 bg-white p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">Immutable history</p>
          <h2 className="text-sm font-bold text-slate-900">Audit trail · snapshots &amp; promotion decisions</h2>
          <p className="mt-1 text-xs text-slate-500">
            Append-only JSONL hash chain · {fmtCount(audit.eventCount)} events · {fmtCount(audit.snapshotEvents)} snapshots · {fmtCount(audit.decisionEvents)} decisions
          </p>
        </div>
        <span className={`rounded-full border px-2 py-0.5 text-[10px] font-bold uppercase ${
          audit.chainValid
            ? 'border-emerald-300 bg-emerald-50 text-emerald-800'
            : 'border-red-300 bg-red-50 text-red-700'
        }`}>
          {audit.chainValid ? 'Hash chain valid' : 'Chain broken'}
        </span>
      </div>
      {audit.latest.length === 0 ? (
        <p className="mt-3 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-500">
          No audit events yet. Saving a shadow snapshot or recording a review appends the first event.
        </p>
      ) : (
        <div className="mt-3 overflow-x-auto rounded-xl border border-slate-200">
          <table className="min-w-full text-left text-xs">
            <thead className="bg-slate-50 text-[11px] uppercase tracking-wide text-slate-500">
              <tr>
                <th className="px-3 py-1.5">When</th>
                <th className="px-3 py-1.5">Type</th>
                <th className="px-3 py-1.5">Date</th>
                <th className="px-3 py-1.5">Detail</th>
                <th className="px-3 py-1.5">Event / hash</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {audit.latest.map((event) => (
                <tr key={event.eventId}>
                  <td className="px-3 py-1.5 text-slate-600">{new Date(event.recordedAt).toLocaleString()}</td>
                  <td className="px-3 py-1.5 font-semibold text-slate-800">{event.type === 'snapshot' ? 'Snapshot' : 'Review'}</td>
                  <td className="px-3 py-1.5 font-mono text-slate-600">{event.dateIso ?? '—'}</td>
                  <td className="px-3 py-1.5 text-slate-600">
                    {event.type === 'snapshot'
                      ? `${event.candidateCount ?? 0} candidates${event.promotionReady !== null ? ` · ready ${event.promotionReady ? 'yes' : 'no'}` : ''}`
                      : `${event.decision ?? '—'}${event.note ? ` · ${event.note}` : ''}${event.promotionReady !== null ? ` · ready ${event.promotionReady ? 'yes' : 'no'}` : ''}`}
                  </td>
                  <td className="px-3 py-1.5 font-mono text-[11px] text-slate-500" title={event.contentHash}>
                    {event.eventId} · {event.contentHash.slice(0, 10)}…
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function PromotionReviewPanel({
  report,
  note,
  onNoteChange,
  onDecision,
  reviewing,
  message,
}: {
  report: RulebookResearchReport;
  note: string;
  onNoteChange: (value: string) => void;
  onDecision: (decision: ResearchPromotionDecision) => void;
  reviewing: ResearchPromotionDecision | null;
  message: string | null;
}) {
  const ready = report.promotion.ready;
  return (
    <section aria-label="Manual promotion review" className="rounded-xl border border-slate-200 bg-white p-4">
      <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">Manual review only</p>
      <h2 className="text-sm font-bold text-slate-900">Record a promotion decision</h2>
      <p className="mt-1 text-xs text-slate-500">
        Approve is allowed only when every active family gate passes. Every decision appends an immutable audit event; nothing auto-promotes into Matchday Slate or tickets.
      </p>
      <label className="mt-2 block text-xs font-semibold text-slate-600" htmlFor="research-review-note">
        Review note (optional, max 500 chars)
      </label>
      <textarea
        id="research-review-note"
        value={note}
        onChange={(event) => onNoteChange(event.target.value)}
        maxLength={500}
        rows={2}
        className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-800"
        placeholder="Reason for hold/reject, or manual approval context"
      />
      <div className="mt-2 flex flex-wrap gap-2">
        {([
          ['hold', 'Record hold', 'border-amber-300 bg-amber-50 text-amber-900 hover:bg-amber-100'],
          ['approve', 'Approve (manual)', 'border-emerald-700 bg-emerald-700 text-white hover:bg-emerald-800 disabled:opacity-50'],
          ['reject', 'Reject', 'border-red-300 bg-red-50 text-red-800 hover:bg-red-100'],
        ] as const).map(([decision, label, className]) => (
          <button
            key={decision}
            type="button"
            onClick={() => onDecision(decision)}
            disabled={reviewing !== null || (decision === 'approve' && !ready)}
            title={decision === 'approve' && !ready ? 'All measurable family gates must pass before approval can be recorded.' : undefined}
            className={`rounded-lg border px-3 py-1.5 text-xs font-semibold cursor-pointer disabled:cursor-not-allowed ${className}`}
          >
            {reviewing === decision ? 'Recording…' : label}
          </button>
        ))}
      </div>
      {message && <p className="mt-2 text-xs text-emerald-800">{message}</p>}
    </section>
  );
}

type ResearchTab = 'locked' | 'rulebook' | 'merged';
type VerdictFilter = 'all' | ResearchVerdict;

export function RulebookResearchView({ selectedDate }: Props) {
  const dateIso = selectedDate ?? todayIsoLocal();
  const [report, setReport] = useState<RulebookResearchReport | null>(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [savedAt, setSavedAt] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reviewNote, setReviewNote] = useState('');
  const [reviewing, setReviewing] = useState<ResearchPromotionDecision | null>(null);
  const [reviewMessage, setReviewMessage] = useState<string | null>(null);
  const [tab, setTab] = useState<ResearchTab>('rulebook');
  const [marketFilter, setMarketFilter] = useState('all');
  const [verdictFilter, setVerdictFilter] = useState<VerdictFilter>('all');

  const load = useCallback(async (date: string) => {
    setLoading(true);
    setError(null);
    setSavedAt(null);
    setReviewMessage(null);
    try {
      const data = await apiFetch<RulebookResearchReport>('/api/analytics/rulebook-research', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ dateIso: date, live: true }),
      });
      setReport(data && Array.isArray(data.candidates) ? data : null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load picks research.');
      setReport(null);
    } finally {
      setLoading(false);
    }
  }, []);

  const saveSnapshot = useCallback(async () => {
    setSaving(true);
    setError(null);
    try {
      const data = await apiFetch<RulebookResearchReport>('/api/analytics/rulebook-research/snapshot', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ dateIso, live: true }),
      });
      setReport(data && Array.isArray(data.candidates) ? data : null);
      setSavedAt(new Date().toLocaleString());
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save the shadow snapshot.');
    } finally {
      setSaving(false);
    }
  }, [dateIso]);

  const recordReview = useCallback(
    async (decision: ResearchPromotionDecision) => {
      setReviewing(decision);
      setError(null);
      try {
        const data = await apiFetch<ResearchReviewResponse>('/api/analytics/rulebook-research/review', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ decision, note: reviewNote, dateIso }),
        });
        setReport((current) =>
          current
            ? { ...current, shadow: data.shadow, promotion: data.promotion }
            : current
        );
        setReviewMessage(
          `Recorded ${decision} decision (${data.event.eventId}). Audit events: ${data.shadow.audit.eventCount}.`
        );
        setReviewNote('');
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Could not record the promotion review.');
      } finally {
        setReviewing(null);
      }
    },
    [dateIso, reviewNote]
  );

  useEffect(() => {
    void load(dateIso);
  }, [dateIso, load]);

  const candidates = report?.candidates ?? [];

  const tabCandidates = useMemo(() => {
    if (tab === 'locked') return candidates.filter((c) => c.sources.includes('Fixed rules'));
    if (tab === 'rulebook') return candidates.filter((c) => c.sources.includes('Daily stats screen'));
    return candidates;
  }, [candidates, tab]);

  const marketOptions = useMemo(
    () => Array.from(new Set(candidates.map((c) => c.selectionLabel))).sort((a, b) => a.localeCompare(b)),
    [candidates]
  );
  const activeMarket = marketFilter !== 'all' && marketOptions.includes(marketFilter) ? marketFilter : 'all';
  const visibleCandidates = tabCandidates.filter(
    (c) =>
      (activeMarket === 'all' || c.selectionLabel === activeMarket) &&
      (verdictFilter === 'all' || c.verdict === verdictFilter)
  );

  const tabCounts = useMemo(() => ({
    rulebook: candidates.filter((c) => c.sources.includes('Daily stats screen')).length,
    locked: candidates.filter((c) => c.sources.includes('Fixed rules')).length,
    merged: candidates.length,
  }), [candidates]);

  const verdictCounts = report?.committee.counts ?? { approve: 0, watch: 0, veto: 0 };
  const agentNames: AgentName[] = ['data', 'pricing', 'critic', 'calibration', 'portfolio'];
  const agentLabels: Record<AgentName, string> = {
    data: 'Data quality',
    pricing: 'Pricing (edge vs price)',
    critic: 'Red-team critic',
    calibration: 'Calibration & sample',
    portfolio: 'Portfolio / risk',
  };

  return (
    <div className="mx-auto flex w-full max-w-7xl flex-col gap-4 p-4 sm:p-6">
      <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="text-xs font-semibold uppercase tracking-wide text-emerald-700">Admin / Research · Shadow only</p>
            <div className="mt-1 flex flex-wrap items-center gap-2">
              <h1 className="text-2xl font-bold text-slate-900">Picks Research</h1>
              <span className="rounded-full border border-amber-300 bg-amber-50 px-2 py-0.5 text-[11px] font-bold uppercase tracking-wide text-amber-800">
                Not live
              </span>
            </div>
            <p className="mt-2 max-w-3xl text-sm text-slate-600">
              Admin-only shadow copy of the Picks page: Daily stats screen, Fixed rules and Merged.
              Adds profit truth (break-even vs hit rate), price-aware agent vetoes, a forward shadow
              ledger and promotion checks. It is not connected to Matchday Slate, user picks or tickets.
            </p>
          </div>
          <div className="flex flex-wrap items-end gap-2">
            <div className="text-sm text-slate-700">
              <span className="mb-1 block text-xs font-semibold uppercase tracking-wide text-slate-500">Matchday</span>
              <div className="rounded-lg border border-slate-300 bg-slate-50 px-3 py-2 font-mono text-sm font-semibold text-slate-900">
                {dateIso}
              </div>
            </div>
            <button
              type="button"
              onClick={() => void load(dateIso)}
              disabled={loading}
              className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-60 cursor-pointer"
            >
              Refresh
            </button>
            <button
              type="button"
              onClick={() => void saveSnapshot()}
              disabled={saving || loading || !report}
              className="rounded-lg border border-emerald-700 bg-emerald-700 px-3 py-2 text-sm font-semibold text-white hover:bg-emerald-800 disabled:opacity-60 cursor-pointer"
            >
              {saving ? 'Saving snapshot…' : 'Save shadow snapshot'}
            </button>
          </div>
        </div>
        {savedAt && <p className="mt-2 text-xs text-emerald-800">Shadow snapshot saved {savedAt}. Re-open and save a settled date to refresh outcomes.</p>}
      </div>

      {error && (
        <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">{error}</div>
      )}

      {loading && !report && <InlineLoading label="Building shadow research report..." />}

      {report && (
        <>
          <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-900">
            <span className="font-semibold">Shadow-only policy:</span> no candidate here can be added to a ticket and nothing changes the live Picks tabs. Use the shadow ledger and promotion checks to decide later; nothing auto-promotes.
          </div>

          <section aria-label="Profit truth" className="space-y-3">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h2 className="text-sm font-bold text-slate-900">Profit truth · flat 1 unit</h2>
              <span className="text-[11px] text-slate-500">
                Study {report.study.sampleDates} dates · {fmtCount(report.study.samplePicks)} samples · reviewed day excluded: {report.excludedDateIso ?? '—'}
              </span>
            </div>
            <div className="grid gap-3 lg:grid-cols-2">
              <SurfaceCard surface={report.surfaces.fixedRulesLifetime} />
              <SurfaceCard surface={report.surfaces.dailyStatsLifetime} />
            </div>
            <div className="grid gap-2 sm:grid-cols-3">
              {([
                ['Today · Fixed rules', report.surfaces.today.fixedRules],
                ['Today · Daily stats screen', report.surfaces.today.dailyStats],
                ['Today · Merged', report.surfaces.today.merged],
              ] as const).map(([label, surface]) => (
                <div key={label} className="rounded-xl border border-slate-200 bg-white px-3 py-2">
                  <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">{label}</p>
                  <p className="mt-1 text-sm font-semibold text-slate-900">
                    {surface.picks} candidate{surface.picks === 1 ? '' : 's'} · {surface.pending} pending · {surface.settled} settled
                    {surface.voids > 0 ? ` · ${surface.voids} void` : ''}
                  </p>
                  <p className="mt-0.5 text-xs text-slate-500">
                    Hit {fmtPercent(surface.hitRate, 1)} · ROI {fmtSignedPercent(surface.roi, 1)}
                  </p>
                </div>
              ))}
            </div>
          </section>

          <section aria-label="Shadow agent committee" className="rounded-xl border border-slate-200 bg-white p-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">Shadow agent committee</p>
                <h2 className="text-sm font-bold text-slate-900">Deterministic gates · no betting instructions</h2>
                <p className="mt-1 text-xs text-slate-500">{report.committee.summary}</p>
              </div>
              <div className="flex flex-wrap gap-2">
                {(['approve', 'watch', 'veto'] as const).map((verdict) => (
                  <span key={verdict} className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-semibold ${VERDICT_STYLES[verdict]}`}>
                    {verdict} <span className="tabular-nums">{verdictCounts[verdict]}</span>
                  </span>
                ))}
              </div>
            </div>

            <div className="mt-3 grid gap-4 lg:grid-cols-2">
              <div className="overflow-x-auto rounded-xl border border-slate-200">
                <table className="min-w-full text-left text-xs">
                  <thead className="bg-slate-50 text-[11px] uppercase tracking-wide text-slate-500">
                    <tr>
                      <th className="px-3 py-1.5">Agent</th>
                      <th className="px-3 py-1.5 text-right">Pass</th>
                      <th className="px-3 py-1.5 text-right">Warn</th>
                      <th className="px-3 py-1.5 text-right">Fail</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {agentNames.map((agent) => {
                      const status = report.committee.agentStatus[agent];
                      return (
                        <tr key={agent}>
                          <td className="px-3 py-1.5 font-medium text-slate-800">{agentLabels[agent]}</td>
                          <td className="px-3 py-1.5 text-right"><AgentStatusCell value={status.pass} tone="pass" /></td>
                          <td className="px-3 py-1.5 text-right"><AgentStatusCell value={status.warn} tone="warn" /></td>
                          <td className="px-3 py-1.5 text-right"><AgentStatusCell value={status.fail} tone="fail" /></td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              <div className="space-y-2">
                <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">Top veto reasons</p>
                {report.committee.reasonCounts.length === 0 ? (
                  <p className="text-xs text-slate-500">No veto reasons on this slate.</p>
                ) : (
                  <ul className="space-y-1 text-xs">
                    {report.committee.reasonCounts.slice(0, 6).map((reason) => (
                      <li key={reason.code} className="flex items-start justify-between gap-2 rounded-lg border border-slate-200 px-2.5 py-1.5">
                        <span className="text-slate-700"><span className="font-mono font-semibold text-slate-900">{reason.code}</span> · {reason.sample}</span>
                        <span className="shrink-0 rounded bg-red-50 px-1.5 py-0.5 font-semibold tabular-nums text-red-700">{reason.count}</span>
                      </li>
                    ))}
                  </ul>
                )}
                {report.committee.portfolioFindings.length > 0 && (
                  <div className="rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-2 text-xs text-amber-900">
                    <p className="font-semibold">Portfolio agent findings</p>
                    <ul className="mt-1 list-disc space-y-0.5 pl-4">
                      {report.committee.portfolioFindings.slice(0, 6).map((finding, idx) => (
                        <li key={idx}>{finding}</li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            </div>
          </section>

          <section aria-label="Rule-based picks shadow copy" className="rounded-xl border border-slate-200 bg-white px-4 py-4 space-y-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">Shadow copy of the Picks page</p>
                <h2 className="text-sm font-bold text-slate-900">Rule-based picks for this slate</h2>
                <p className="text-xs text-slate-500">Same three tabs as the daily Picks page, with verdicts and veto reasons attached.</p>
              </div>
              <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs font-semibold text-slate-700">{fmtCount(tabCounts.merged)} candidates</span>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs font-semibold uppercase tracking-wide text-slate-500">Market</span>
              <button
                type="button"
                onClick={() => setMarketFilter('all')}
                className={`rounded-full border px-2.5 py-1 text-xs font-semibold cursor-pointer ${activeMarket === 'all' ? 'border-slate-800 bg-slate-800 text-white' : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'}`}
              >
                All
              </button>
              {marketOptions.map((market) => (
                <button
                  key={market}
                  type="button"
                  onClick={() => setMarketFilter(market)}
                  className={`rounded-full border px-2.5 py-1 text-xs font-semibold cursor-pointer ${activeMarket === market ? 'border-slate-800 bg-slate-800 text-white' : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'}`}
                >
                  {market}
                </button>
              ))}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs font-semibold uppercase tracking-wide text-slate-500">Shadow verdict</span>
              {([
                ['all', 'All', tabCounts.merged],
                ['approve', 'Approve', verdictCounts.approve],
                ['watch', 'Watch', verdictCounts.watch],
                ['veto', 'Veto', verdictCounts.veto],
              ] as const).map(([value, label, count]) => (
                <button
                  key={value}
                  type="button"
                  onClick={() => setVerdictFilter(value)}
                  className={`rounded-full border px-2.5 py-1 text-xs font-semibold cursor-pointer ${
                    verdictFilter === value
                      ? 'border-emerald-700 bg-emerald-700 text-white'
                      : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
                  }`}
                >
                  {label} ({count})
                </button>
              ))}
            </div>

            <div className="flex flex-wrap gap-2" role="tablist" aria-label="Shadow pick sets">
              <button
                id="research-pick-set-tab-rulebook"
                type="button"
                role="tab"
                aria-selected={tab === 'rulebook'}
                onClick={() => setTab('rulebook')}
                className={`rounded-lg border px-3 py-1.5 text-sm font-semibold cursor-pointer ${tab === 'rulebook' ? 'border-emerald-700 bg-emerald-700 text-white' : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'}`}
              >
                Daily stats screen <span className={`ml-1 text-xs ${tab === 'rulebook' ? 'text-emerald-100' : 'text-slate-500'}`}>({fmtCount(tabCounts.rulebook)})</span>
              </button>
              <button
                id="research-pick-set-tab-locked"
                type="button"
                role="tab"
                aria-selected={tab === 'locked'}
                onClick={() => setTab('locked')}
                className={`rounded-lg border px-3 py-1.5 text-sm font-semibold cursor-pointer ${tab === 'locked' ? 'border-emerald-700 bg-emerald-700 text-white' : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'}`}
              >
                Fixed rules <span className={`ml-1 text-xs ${tab === 'locked' ? 'text-emerald-100' : 'text-slate-500'}`}>({fmtCount(tabCounts.locked)})</span>
              </button>
              <button
                id="research-pick-set-tab-merged"
                type="button"
                role="tab"
                aria-selected={tab === 'merged'}
                onClick={() => setTab('merged')}
                className={`rounded-lg border px-3 py-1.5 text-sm font-semibold cursor-pointer ${tab === 'merged' ? 'border-emerald-700 bg-emerald-700 text-white' : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'}`}
              >
                Merged (Fixed rules &amp; Daily stats screen) <span className={`ml-1 text-xs ${tab === 'merged' ? 'text-emerald-100' : 'text-slate-500'}`}>({fmtCount(tabCounts.merged)})</span>
              </button>
            </div>

            {visibleCandidates.length === 0 ? (
              <p className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-4 text-sm text-slate-500">
                No picks match this tab and filter for {dateIso}.
              </p>
            ) : (
              <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
                {visibleCandidates.map((candidate) => (
                  <PickCardShell key={candidate.key} candidate={candidate}>
                    <CandidateMetrics candidate={candidate} />
                    <AgentReasons candidate={candidate} />
                  </PickCardShell>
                ))}
              </div>
            )}

            <p className="text-[11px] text-slate-500">
              Shadow copy only. Daily stats screen and Fixed rules are displayed with no ticket actions; verdicts come from the deterministic shadow committee above.
            </p>
          </section>

          <section aria-label="Monitor trend" className="grid gap-3 xl:grid-cols-2">
            <MonitorTable title="Daily stats screen · monitor" days={report.monitor.dailyStats.days} />
            <MonitorTable title="Fixed rules · monitor" days={report.monitor.fixedRules.days} />
          </section>

          <ShadowLedgerPanel shadow={report.shadow} promotion={report.promotion} />

          <FamilyReadinessPanel promotion={report.promotion} />

          <PreregistrationPanel preregistration={report.preregistration} />

          <PromotionReviewPanel
            report={report}
            note={reviewNote}
            onNoteChange={setReviewNote}
            onDecision={(decision) => void recordReview(decision)}
            reviewing={reviewing}
            message={reviewMessage}
          />

          <AuditTrailPanel shadow={report.shadow} />

          <section aria-label="Research caveats" className="rounded-xl border border-slate-200 bg-slate-50 px-4 py-3">
            <h2 className="text-xs font-bold uppercase tracking-wide text-slate-600">Caveats</h2>
            <ul className="mt-1.5 list-disc space-y-1 pl-4 text-[11px] text-slate-600">
              {report.caveats.map((caveat, idx) => (
                <li key={idx}>{caveat}</li>
              ))}
            </ul>
          </section>
        </>
      )}
    </div>
  );
}
