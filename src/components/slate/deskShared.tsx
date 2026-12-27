import type { ReactNode } from 'react';
import type { ConfidenceClass, FrameworkStatus } from '../../framework/config.ts';
import type { Fixture } from '../../types/fixtures.ts';
import { fixtureStateLabel } from '../../utils/slateDesk.ts';
import { frameworkTone } from '../../utils/uiTone.ts';
import { fmtPercent, fmtSignedPercent } from '../../utils/format.ts';

/**
 * Small presentational pieces shared by the Matchday desk pages.
 *
 * The desk repeats the same handful of concepts (a panel, a family result, a
 * confidence class, a fixture state) on three screens; keeping them here means
 * a chip can never read differently between the dashboard and the picks table.
 */

interface DeskPanelProps {
  title: ReactNode;
  subtitle?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
  bodyClassName?: string;
}

/** Titled section with an optional action, without forcing a table border. */
export function DeskPanel({
  title,
  subtitle,
  actions,
  children,
  className = '',
  bodyClassName = '',
}: DeskPanelProps) {
  return (
    <section className={`space-y-2.5 ${className}`}>
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div className="min-w-0">
          <h2 className="text-lg font-bold tracking-tight text-slate-900">
            {title}
          </h2>
          {subtitle && <p className="text-sm text-slate-500">{subtitle}</p>}
        </div>
        {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
      </div>
      <div className={bodyClassName}>{children}</div>
    </section>
  );
}

/**
 * Kickoff labels from the server already carry a zone suffix ("15:00 CAT");
 * older snapshots and test fixtures may not, so add it only when missing.
 */
export function kickoffLabel(
  time: string | null | undefined,
  zone = 'CAT'
): string {
  const trimmed = (time ?? '').trim();
  if (!trimmed) return `TBD ${zone}`;
  return /[A-Za-z]{2,5}$/.test(trimmed) ? trimmed : `${trimmed} ${zone}`;
}

/** Compact kickoff · competition · score · state line shared by pick rows. */
export function FixtureMeta({
  kickoffTime,
  competition,
  score,
  state,
  zone = 'CAT',
  className = '',
}: {
  kickoffTime: string | null | undefined;
  competition: string;
  score?: string | null;
  state?: string | null;
  zone?: string;
  className?: string;
}) {
  return (
    <div
      className={`flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-500 ${className}`}
    >
      <span className="whitespace-nowrap font-mono tabular-nums text-slate-600">
        {kickoffLabel(kickoffTime, zone)}
      </span>
      <span aria-hidden="true">·</span>
      <span>{competition}</span>
      {score && (
        <>
          <span aria-hidden="true">·</span>
          <span className="whitespace-nowrap font-mono tabular-nums text-slate-700">
            {score}
          </span>
        </>
      )}
      {state && (
        <>
          <span aria-hidden="true">·</span>
          <span>{state}</span>
        </>
      )}
    </div>
  );
}

/** Signed percentage with a semantic tone; never colour alone (the sign stays). */
export function RoiValue({
  value,
  digits = 1,
  className = '',
}: {
  value: number | null;
  digits?: number;
  className?: string;
}) {
  const tone =
    value === null
      ? 'text-slate-500'
      : value > 0
        ? 'text-emerald-700'
        : value < 0
          ? 'text-red-600'
          : 'text-slate-600';
  return (
    <span className={`font-mono tabular-nums ${tone} ${className}`}>
      {fmtSignedPercent(value, digits)}
    </span>
  );
}

/** Unsigned percentage for hit rates and probabilities. */
export function RateValue({
  value,
  digits = 1,
  className = '',
}: {
  value: number | null;
  digits?: number;
  className?: string;
}) {
  return (
    <span className={`font-mono tabular-nums text-slate-700 ${className}`}>
      {fmtPercent(value, digits)}
    </span>
  );
}

const CONFIDENCE_TONE: Record<ConfidenceClass, string> = {
  High: 'border-emerald-200 bg-emerald-50 text-emerald-800',
  Medium: 'border-sky-200 bg-sky-50 text-sky-800',
  Low: 'border-amber-200 bg-amber-50 text-amber-800',
  'Insufficient evidence': 'border-slate-200 bg-slate-50 text-slate-600',
};

export function ConfidenceBadge({
  confidence,
}: {
  confidence: ConfidenceClass | null | undefined;
}) {
  if (!confidence) return <span className="text-slate-500">—</span>;
  return (
    <span
      className={`inline-flex items-center rounded-full border px-2 py-0.5 text-xs font-semibold ${CONFIDENCE_TONE[confidence]}`}
    >
      {confidence === 'Insufficient evidence' ? 'Insufficient' : confidence}
    </span>
  );
}

export function FrameworkBadge({
  status,
  label,
}: {
  status: FrameworkStatus | null | undefined;
  label?: string;
}) {
  if (!status) return <span className="text-slate-500">—</span>;
  return (
    <span
      className={`inline-flex items-center rounded-full border px-2 py-0.5 text-xs font-semibold ${frameworkTone(status)}`}
    >
      {label ?? status.replace('_', ' ')}
    </span>
  );
}

export function FixtureStateBadge({ fixture }: { fixture: Fixture }) {
  const tone =
    fixture.status === 'Finished'
      ? 'border-slate-200 bg-slate-100 text-slate-600'
      : fixture.status === 'Live'
        ? 'border-sky-200 bg-sky-50 text-sky-700'
        : fixture.status === 'Void'
          ? 'border-amber-200 bg-amber-50 text-amber-700'
          : fixture.awaitingResult
            ? 'border-amber-200 bg-amber-50 text-amber-700'
            : 'border-slate-200 bg-white text-slate-600';
  return (
    <span
      className={`inline-flex items-center whitespace-nowrap rounded-full border px-2 py-0.5 text-xs font-medium ${tone}`}
    >
      {fixtureStateLabel(fixture)}
    </span>
  );
}

interface LeagueSelectProps {
  fixtures: Fixture[];
  value: string;
  onChange: (value: string) => void;
  id?: string;
  className?: string;
}

/** One competition scope control, shared by the dashboard and the register. */
export function LeagueSelect({
  fixtures,
  value,
  onChange,
  id,
  className = '',
}: LeagueSelectProps) {
  const counts = new Map<string, number>();
  for (const fixture of fixtures) {
    counts.set(fixture.competition, (counts.get(fixture.competition) ?? 0) + 1);
  }
  const competitions = [...counts.entries()].sort(
    (a, b) => b[1] - a[1] || a[0].localeCompare(b[0])
  );

  return (
    <select
      id={id}
      value={value}
      onChange={(event) => onChange(event.target.value)}
      aria-label="Filter by league"
      className={`h-9 rounded-lg border border-slate-200 bg-white px-2.5 text-sm text-slate-700 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-700 ${className}`}
    >
      <option value="ALL">All leagues</option>
      {competitions.map(([name, count]) => (
        <option key={name} value={name}>
          {name} ({count})
        </option>
      ))}
    </select>
  );
}
