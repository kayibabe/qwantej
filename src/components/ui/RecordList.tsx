import type { HTMLAttributes, ReactNode } from 'react';
import { ArrowDown, ArrowUp } from 'lucide-react';
import type { SortDirection } from '../../utils/tableSort.ts';

/**
 * Responsive record surfaces for wide data sets.
 *
 * A dense table on a narrow card forces horizontal scrolling, so these views
 * use stacked rows whose fields wrap into labelled grids instead. Every field
 * stays visible at every width and nothing overlaps.
 */

export function RecordList({
  children,
  ariaLabel,
  className = '',
  plain = false,
}: {
  children: ReactNode;
  ariaLabel: string;
  className?: string;
  /** Drops the card border/rounding when the caller already provides one. */
  plain?: boolean;
}) {
  return (
    <ol
      aria-label={ariaLabel}
      className={`divide-y divide-slate-100 min-w-0 ${
        plain ? '' : 'rounded-xl border border-slate-200 bg-white'
      } ${className}`}
    >
      {children}
    </ol>
  );
}

export function RecordRow({
  children,
  className = '',
  ...props
}: HTMLAttributes<HTMLLIElement>) {
  return (
    <li className={`min-w-0 p-3.5 sm:p-4 ${className}`} {...props}>
      {children}
    </li>
  );
}

export function RecordField({
  label,
  children,
  className = '',
  align = 'left',
  inline = false,
}: {
  label: ReactNode;
  children: ReactNode;
  className?: string;
  /** Aligns the value edge; the label always starts at the field's left. */
  align?: 'left' | 'right';
  /** Keeps the label and value on one line instead of stacking them. */
  inline?: boolean;
}) {
  return (
    <div
      className={`min-w-0 ${
        inline ? 'flex flex-wrap items-baseline gap-x-1.5' : ''
      } ${className}`}
    >
      <dt className="flex min-w-0 flex-wrap items-center gap-x-1 gap-y-0.5 text-xs font-medium text-slate-500">
        {label}
        {inline && <span aria-hidden="true">:</span>}
      </dt>
      <dd
        className={`min-w-0 break-words text-sm text-slate-800 ${
          inline ? '' : 'mt-0.5'
        } ${align === 'right' ? 'text-right' : ''}`}
      >
        {children}
      </dd>
    </div>
  );
}

export interface RecordSortChoice {
  key: string;
  label: string;
  defaultDirection?: SortDirection;
}

interface RecordSortControlProps {
  value: string;
  direction: SortDirection;
  choices: ReadonlyArray<RecordSortChoice>;
  onChange: (key: string, direction: SortDirection) => void;
  /** A choice that keeps the source order and therefore has no reverse. */
  preserveKey?: string;
  className?: string;
}

/** Compact sort control that wraps cleanly instead of living in a wide header. */
export function RecordSortControl({
  value,
  direction,
  choices,
  onChange,
  preserveKey = 'default',
  className = '',
}: RecordSortControlProps) {
  const canReverse = value !== preserveKey;
  return (
    <div
      className={`flex flex-wrap items-center gap-1.5 text-xs text-slate-600 ${className}`}
    >
      <label className="inline-flex min-w-0 items-center gap-1.5">
        <span className="font-semibold">Sort</span>
        <select
          value={value}
          onChange={(event) => {
            const nextKey = event.target.value;
            const nextDirection =
              nextKey === value
                ? direction
                : choices.find((choice) => choice.key === nextKey)
                    ?.defaultDirection ?? 'desc';
            onChange(nextKey, nextDirection);
          }}
          className="h-8 max-w-[12rem] rounded-lg border border-slate-200 bg-white px-2 text-xs text-slate-700 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-700"
        >
          {choices.map((choice) => (
            <option key={choice.key} value={choice.key}>
              {choice.label}
            </option>
          ))}
        </select>
      </label>
      {canReverse && (
        <button
          type="button"
          onClick={() =>
            onChange(value, direction === 'asc' ? 'desc' : 'asc')
          }
          aria-label={`Sort ${direction === 'asc' ? 'descending' : 'ascending'}`}
          className="inline-flex h-8 items-center gap-1 rounded-lg border border-slate-200 bg-white px-2 font-semibold text-slate-600 hover:bg-slate-50 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-700"
        >
          {direction === 'asc' ? (
            <ArrowUp className="h-3.5 w-3.5" aria-hidden="true" />
          ) : (
            <ArrowDown className="h-3.5 w-3.5" aria-hidden="true" />
          )}
          {direction === 'asc' ? 'Asc' : 'Desc'}
        </button>
      )}
    </div>
  );
}
